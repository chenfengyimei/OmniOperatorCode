#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { version } from '@omnioperator/pd-contracts';
import { cleanText, exitFor, exits, fault, requireThat, safeText } from '@omnioperator/product-core';
import { connect, type ProductRun, type Project, type Run } from '@omnioperator/product-sdk';
import { configureProjectModel, projectModel } from '@omnioperator/product-sdk/model-v1';
import { operate } from '@omnioperator/product-sdk/operator-v1';

import { owner } from './owner.js';
import { interventionView, reviews, setup, tui } from './terminal.js';

const help = `OmniOperatorCode  ${version}  ·  Local Preview

  omnicode [directory]                       进入终端对话，自动连接本机服务
  omnicode cli [directory]                   同上，也可用 --project 指定项目
  omnicode init [directory] [--trust]        登记目录，显式允许本机使用
  omnicode web [directory|start|status|stop] [--project directory] [--trust] [--no-open]
  omnicode desktop [directory] [--project directory] [--trust] [--no-open]
  web 打开浏览器，desktop 优先打开独立应用窗口。默认直接进入当前受信项目的完整工作台。
  首次使用请在系统窗口或启动终端核对并确认目录。仅需手动限权时可用 --no-open。
  omnicode setup | doctor | version
  omnicode ask|plan|run [text]               咨询、规划或申请受控工程执行
  omnicode resume [session]
  omnicode project list|status|trust|revoke|scan|files|checkpoint|inspect
  omnicode session list|new|show|fork|archive|resume|clear [id]
  omnicode task list|show|cancel|pause|resume [run]
  omnicode diff|tests [run]                  查看最近候选差异或测试证据
  omnicode delivery apply|undo|commit <run>  准备单次交付，核对文件、候选和父提交
  omnicode delivery approve|reject|resolve <ticket> <digest>
  omnicode delivery inspect <ticket>
  omnicode delivery publish <run>             预览双端发布，单独批准后才发送
  omnicode delivery send|withdraw|reconcile|repair <ticket> <digest>
  omnicode terminal <run> [generation]       重新连接或按代次领取观察租约
  omnicode search <text> [cursor]
  omnicode draft <session> [--stdin --revision N]
  omnicode worker list
  omnicode arcs [action] [JSON]            编辑 ARCS 和工程介入，arcs help 查看参数
  omnicode interventions [run]              查看介入、执行代次、恢复及交付状态
  omnicode approval list|approve|reject [id] [--revision N]
  omnicode model show|local <base> <model>|go  [--tokens N] [--cost N] [--rate N]
  omnicode config [zh|en] | budget | export
  omnicode daemon status|start|stop | api start|status|stop [--ttl seconds]
  omnicode sandbox | logs [cursor]

  --project <dir>  --session <id>  --key <id>  --stdin  --background
  --json  --jsonl  --revision <number>  --help  --version

Token 和费用上限首次默认 0（不限），切换模型时省略的设置保持不变。
费用使用微美元，费率按每百万 Token 计，默认 1000000，须为正整数。Go 每次外发前须复核。
未配置真实受管环境时，run 明确拒绝。请使用 ask 或 plan 进行咨询。`;
const str = { type: 'string' } as const,
  flag = { type: 'boolean' } as const;
const output = (s: string) => process.stdout.write(s + '\n');
const number = (s?: string) => {
  requireThat(s && /^(0|[1-9][0-9]*)$/.test(s) && Number.isSafeInteger(Number(s)));
  return Number(s);
};
async function readInput() {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    text += chunk;
    requireThat(text.length <= 65538);
  }
  return text.trimEnd();
}
async function runCli() {
  const { values: v, positionals: a } = parseArgs({
    allowPositionals: true,
    options: {
      json: flag,
      jsonl: flag,
      stdin: flag,
      background: flag,
      trust: flag,
      'no-open': flag,
      project: str,
      session: str,
      key: str,
      tokens: str,
      cost: str,
      rate: str,
      revision: str,
      ttl: str,
      help: { ...flag, short: 'h' },
      version: { ...flag, short: 'v' },
    },
  });
  requireThat(!(v.json && v.jsonl));
  const machine = v.json || v.jsonl;
  function print(x: unknown) {
    if (machine) output(JSON.stringify(x));
    else if (typeof x === 'string') output(safeText(x));
    else output(safeText(JSON.stringify(x, null, 2)));
  }
  const [cmd, sub, arg] = a;
  if (v.help || cmd === 'help') {
    print(help);
    return;
  }
  if (v.version || cmd === 'version') {
    print(machine ? { version } : version);
    return;
  }
  const builtins = new Set([
    'init',
    'setup',
    'doctor',
    'ask',
    'plan',
    'run',
    'resume',
    'project',
    'session',
    'task',
    'worker',
    'arcs',
    'interventions',
    'delivery',
    'draft',
    'search',
    'terminal',
    'diff',
    'tests',
    'approval',
    'model',
    'config',
    'budget',
    'export',
    'daemon',
    'web',
    'desktop',
    'cli',
    'api',
    'sandbox',
    'logs',
  ]);
  const visual = cmd === 'web' || cmd === 'desktop';
  requireThat(!v['no-open'] || visual);
  const interactive =
    !cmd || cmd === 'cli' || (!builtins.has(cmd) && statSync(cmd, { throwIfNoEntry: false })?.isDirectory());
  if (cmd === 'cli') requireThat(!arg && !(sub && v.project));
  if (interactive && !process.stdin.isTTY) {
    print(help);
    return;
  }
  const folder = visual && sub && !['start', 'status', 'stop'].includes(sub) ? sub : undefined;
  const path = resolve(
    v.project ?? folder ?? (cmd === 'cli' || cmd === 'init' ? sub : interactive ? cmd : undefined) ?? '.',
  );
  if (visual) {
    requireThat(!machine && !arg && !v.stdin);
    if (folder) requireThat(!v.project && statSync(folder, { throwIfNoEntry: false })?.isDirectory());
    const { launchWeb } = await import('@omnioperator/web-gateway');
    return launchWeb({
      directory: path,
      action: folder ? 'start' : (sub ?? 'start'),
      trust: v.trust ?? false,
      open: v['no-open'] ? 'manual' : cmd,
      assets: fileURLToPath(new URL('./web', import.meta.url)),
      output: (s) => output(safeText(s)),
    });
  }
  const key = v.key ?? randomUUID();
  if (cmd === 'daemon' && sub !== 'start' && sub !== 'stop' && sub !== 'status') throw Error('INVALID');
  const client = await connect({ start: cmd !== 'daemon' || sub === 'start' });
  const call = client.call;
  try {
    if (cmd === 'daemon') {
      print(await call(sub === 'stop' ? 'daemon.stop' : 'daemon.status', {}));
      return;
    }
    if (cmd === 'doctor' || cmd === 'sandbox') {
      print(await call('daemon.doctor', {}));
      return;
    }
    if (cmd === 'config') {
      const current = await call('config.get', {});
      if (sub) {
        requireThat(sub === 'zh' || sub === 'en');
        print(await call('config.set', { locale: sub, revision: current.revision, key }));
      } else print(current);
      return;
    }
    if (cmd === 'api' && sub !== 'start') {
      requireThat(sub === 'status' || sub === 'stop');
      print(await call(sub === 'stop' ? 'api.stop' : 'api.status', {}));
      return;
    }
    if (cmd === 'project' && sub === 'list') {
      print(await call('projects.list', {}));
      return;
    }
    const p = await client.projects.open({ path });
    const project = p.id;
    const revision = (current: number) => (v.revision ? number(v.revision) : current);
    const setTrust = async (trusted: boolean) =>
      call('projects.trust', { project, trusted, revision: revision(p.info.revision), key });
    if (interactive || cmd === 'resume') {
      requireThat(!machine);
      await tui(client, p, cmd === 'cli' ? v.session : (sub ?? v.session));
      return;
    }
    if (cmd === 'terminal' && sub)
      return print(
        await operate(
          project,
          arg
            ? { action: 'take', run: sub, owner: randomUUID(), generation: number(arg), key }
            : { action: 'terminal', run: sub },
        ),
      );
    if (cmd === 'delivery') return print(await owner(project, a.slice(1), key));
    if (cmd === 'draft' && sub)
      return print(
        await operate(
          project,
          v.stdin
            ? { action: 'save', session: sub, revision: number(v.revision), text: await readInput(), key }
            : { action: 'draft', session: sub },
        ),
      );
    if (cmd === 'search' && sub)
      return print(await operate(project, { action: 'search', query: sub, after: number(arg ?? '0') }));
    if (cmd === 'init') {
      print(v.trust && !p.info.trusted ? await setTrust(true) : p.info);
      return;
    }
    if (cmd === 'setup') {
      requireThat(process.stdin.isTTY && !machine);
      await setup(client, p);
      return;
    }
    if (cmd === 'api') {
      print(await call('api.start', { project, ttl: number(v.ttl ?? '300') }));
      return;
    }
    if (cmd === 'project') {
      switch (sub) {
        case 'inspect':
          return print(await p.inspect());
        case 'checkpoint':
          return print(await p.checkpoint());
        case 'scan':
          return print(await call('workspace.scan', { project }));
        case 'files':
          return print(await call('workspace.list', { project, after: number(arg ?? '0') }));
        case 'status':
          return print(p.info);
        case 'trust':
        case 'revoke':
          return print(await setTrust(sub === 'trust'));
        default:
          throw Error('INVALID');
      }
    }
    if (cmd === 'arcs') {
      requireThat(!(v.stdin && arg) && a.length <= 3);
      return print(await (await import('./arcs.js')).editor(p, sub, v.stdin ? await readInput() : arg, key));
    }
    if (cmd === 'interventions') return print(await interventionView(p, sub, !!machine));
    if (cmd === 'diff' || cmd === 'tests') return print(await reviews(p, cmd, sub, !!machine));
    if (cmd === 'budget') return print(await call('usage.get', { project }));
    if (cmd === 'export') return print(await call('project.export', { project }));
    if (cmd === 'logs') return print(await call('events.list', { project, after: number(sub ?? '0') }));
    if (cmd === 'worker' && sub === 'list') return print(await call('workers.list', { project }));
    if (cmd === 'model') {
      const current = await projectModel(client, p);
      if (!sub || sub === 'show') return print(current);
      requireThat((sub === 'local' && arg && a[3]) || sub === 'go');
      const destination = {
        key,
        revision: revision(current?.revision ?? 0),
        provider: sub,
        model: sub === 'go' ? 'deepseek-v4.1-flash' : (a[3] ?? ''),
        endpoint: sub === 'go' ? 'https://opencode.ai/inference/go/openai/v1' : (arg ?? ''),
      } as const;
      const tokens = v.tokens === undefined ? undefined : number(v.tokens);
      const cost = v.cost === undefined ? undefined : number(v.cost);
      const rate = v.rate === undefined ? undefined : number(v.rate);
      // Preserve the original method and receipt for existing PD05 commands.
      if (tokens && cost && rate)
        return print(await call('model.set', { project, ...destination, tokens, cost, rate }));
      return print(
        await configureProjectModel(p, {
          ...destination,
          ...(tokens !== undefined && { tokens }),
          ...(cost !== undefined && { cost }),
          ...(rate !== undefined && { rate }),
        }),
      );
    }
    if (cmd === 'session') {
      if (sub === 'list') return print(await p.conversations.list());
      if (sub === 'new' || sub === 'fork') {
        if (sub === 'fork') requireThat(arg);
        return print(
          (
            await p.conversations.create({
              title: sub === 'new' ? (arg ?? '新会话') : '分支',
              requestKey: key,
              ...(sub === 'fork' && arg ? { parent: arg } : {}),
            })
          ).info,
        );
      }
      requireThat(arg);
      const c = await p.conversations.open(arg);
      if (sub === 'show') return print(await c.get());
      requireThat(sub === 'archive' || sub === 'resume' || sub === 'clear');
      return print(
        await call('conversations.change', {
          session: arg,
          key,
          project,
          revision: revision(c.info.revision),
          action: sub,
        }),
      );
    }
    if (cmd === 'approval') {
      if (sub === 'list') return print(await p.approvals());
      requireThat(arg && (sub === 'approve' || sub === 'reject') && v.revision);
      return print(await p.decide(arg, number(v.revision), sub, key));
    }
    if (cmd === 'task') {
      if (sub === 'list')
        return print(await call('runs.list', { project, ...(v.session ? { session: v.session } : {}) }));
      requireThat(arg);
      const r = p.run(arg),
        status = await r.status();
      if (sub === 'show') return print(status);
      requireThat(sub === 'pause' || sub === 'resume' || sub === 'cancel');
      return print(await r.control(sub, revision(status.revision), key));
    }
    requireThat(cmd === 'ask' || cmd === 'plan' || cmd === 'run');
    requireThat(!v.stdin || !sub);
    const text = cleanText(v.stdin ? await readInput() : a.slice(1).join(' '));
    requireThat(Array.from(text).length <= 32768);
    const run = await submit(p, cmd === 'run' ? 'build' : cmd, text, key, v.session);
    if (v.background) return print({ run: run.id, key, session: (await run.status()).session });
    const result = await wait(run, !!v.jsonl);
    if (!machine && result.state === 'completed') print(result.answer);
    else print(result);
    process.exitCode = exitFor(result);
  } finally {
    client.close();
  }
}
async function submit(p: Project, mode: ProductRun['mode'], text: string, key: string, session?: string) {
  const c = session
    ? await p.conversations.open(session)
    : await p.conversations.create({
        title: 'OmniCode · ' + mode,
        requestKey: createHash('sha256')
          .update('session:' + key)
          .digest('hex'),
      });
  return c.submit({ mode, text, requestKey: key });
}
async function wait(run: Run, jsonl: boolean) {
  const abort = new AbortController();
  const detach = () => abort.abort();
  process.once('SIGINT', detach);
  try {
    if (jsonl) for await (const event of run.events(0, abort.signal)) output(JSON.stringify(event));
    return await run.result(abort.signal);
  } catch (e) {
    if (abort.signal.aborted) {
      process.stderr.write('Detached · ' + run.id + '\n');
      throw Error('INTERRUPTED');
    }
    throw e;
  } finally {
    process.off('SIGINT', detach);
  }
}
try {
  await runCli();
} catch (e) {
  const invalid = e instanceof Error && 'code' in e && String(e.code).startsWith('ERR_PARSE_ARGS');
  const code = invalid ? 'INVALID' : fault(e);
  process.stderr.write(JSON.stringify({ error: code, exit: exits[code] }) + '\n');
  process.exitCode = exits[code];
}
