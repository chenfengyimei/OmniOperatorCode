import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { fault, requireThat, safeText } from '@omnioperator/product-core';
import type { Client, Project, Run } from '@omnioperator/product-sdk';

const write = (text: string) => process.stdout.write(text);
const show = (x: unknown) => write(safeText(typeof x === 'string' ? x : JSON.stringify(x, null, 2)) + '\n');

import { projectModel } from '@omnioperator/product-sdk/model-v1';
import { operate } from '@omnioperator/product-sdk/operator-v1';
import { owner } from './owner.js';

const commands = [
  '/terminal',
  '/delivery',
  '/search',
  '/draft',
  '/save',
  '/ask',
  '/plan',
  '/run',
  '/sessions',
  '/use',
  '/new',
  '/fork',
  '/history',
  '/tasks',
  '/follow',
  '/workers',
  '/arcs',
  '/interventions',
  '/approvals',
  '/approve',
  '/reject',
  '/cancel',
  '/pause',
  '/resume',
  '/usage',
  '/settings',
  '/doctor',
  '/scan',
  '/files',
  '/diff',
  '/tests',
  '/check',
  '/logs',
  '/help',
  '/exit',
];
const matchingCommands = (prefix: string) => commands.filter((command) => command.startsWith(prefix));
// A terminal may send Tab and Enter in the same read. In a pasted chunk
// readline can leave a literal tab instead of calling its completer.
// Never infer a mutation, confirmation, free text or an argument from it.
const views = new Set([
  '/help',
  '/doctor',
  '/draft',
  '/sessions',
  '/history',
  '/tasks',
  '/workers',
  '/arcs',
  '/interventions',
  '/approvals',
  '/usage',
  '/settings',
  '/files',
  '/diff',
  '/tests',
  '/logs',
]);
function commandLine(line: string) {
  const raw = line.trim();
  if (!/^\/[a-z]+\t$/.test(line)) return raw;
  const matches = matchingCommands(raw);
  const [only] = matches;
  return only && matches.length === 1 && views.has(only) ? only : raw;
}
function reader() {
  return createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
    historySize: 64,
    removeHistoryDuplicates: true,
    completer: (s: string): [string[], string] => [matchingCommands(s), s],
  });
}
type Reader = ReturnType<typeof reader>;
async function withReader(use: (rl: Reader) => Promise<void>) {
  const rl = reader();
  try {
    await use(rl);
  } finally {
    rl.close();
  }
}
async function configure(rl: Reader, c: Client, p: Project) {
  show('OmniOperatorCode · ' + p.info.path);
  if (!p.info.trusted) {
    // Keep the trust response out of the conversation's command history.
    rl.once('history', (history) => {
      history.length = 0;
    });
    const pending = new AbortController();
    const cancel = () => pending.abort();
    rl.once('SIGINT', cancel);
    rl.once('close', cancel);
    try {
      const answer = await rl.question('信任此项目并允许本机索引？输入 trust 确认 › ', {
        signal: pending.signal,
      });
      requireThat(answer === 'trust', 'DENIED');
    } catch (error) {
      if (pending.signal.aborted) throw Error('INTERRUPTED');
      throw error;
    } finally {
      rl.off('SIGINT', cancel);
      rl.off('close', cancel);
    }
    await p.trust(true);
  }
  const model = await projectModel(c, p);
  if (model) show(model.provider + ' · ' + model.model);
  else show('暂未配置模型。请先用 omnicode model local 或 omnicode model go 设置模型，项目预算默认不限。');
}
export async function setup(c: Client, p: Project) {
  await withReader((rl) => configure(rl, c, p));
}
export function fit(text: string, width: number) {
  const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  let line = '',
    used = 0;
  for (const { segment } of seg.segment(safeText(text).replaceAll('\n', ' '))) {
    const n =
      /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}\p{Extended_Pictographic}\uFF01-\uFF60]/u.test(
        segment,
      )
        ? 2
        : 1;
    if (used + n > width - 1) return line + '…';
    line += segment;
    used += n;
  }
  return line;
}
export async function interventionView(p: Project, run?: string, machine = false) {
  const { interventions: v } = (await p.inspect()) as {
    interventions: { alerts: Entry[]; recent: Entry[]; older: number } | null;
  };
  type Entry = {
    run: string;
    mode: string;
    state: string;
    reason?: string;
    unresolved: boolean;
    actions: string[];
    workers: unknown[];
    proofs: number;
  };
  requireThat(v, 'DENIED');
  if (run) {
    const row = [...v.alerts, ...v.recent].find((r) => r.run === run);
    requireThat(row, 'UNAVAILABLE');
    return row;
  }
  if (machine) return v;
  const line = (r: Entry) =>
    [
      r.unresolved ? '!' : '·',
      r.run,
      r.mode,
      r.state,
      r.reason ?? '',
      r.workers.length + ' workers',
      r.proofs + ' proofs',
      r.actions.join(' '),
    ]
      .filter(Boolean)
      .join('  ');
  return [
    '待处理  ' + v.alerts.length,
    ...v.alerts.map(line),
    '近期  ' + v.recent.length + '  ·  更早  ' + v.older,
    ...v.recent.map(line),
    'interventions <run>  查看审批、执行代次、交付单和未决用量',
  ].join('\n');
}

export async function reviews(p: Project, kind: 'diff' | 'tests', id?: string, machine = false) {
  const info = (await p.inspect()) as {
    reviews: {
      decision: { id: string; candidate: string; evidence: string[] };
      tests: { operation: string; status: string; exit: number | null }[];
      changes: { file: string; patch: string }[];
    }[];
  };
  const review = id ? info.reviews.find((r) => r.decision.id === id) : info.reviews[0];
  if (!review) {
    requireThat(!id, 'UNAVAILABLE');
    return machine ? [] : '暂无可见的已验证候选';
  }
  const { decision, tests, changes } = review;
  if (machine) return { decision, ...(kind === 'diff' ? { changes } : { tests }) };
  const details =
    kind === 'diff'
      ? changes.map((row) => '--- a/' + row.file + '\n+++ b/' + row.file + '\n' + row.patch)
      : tests.map((row) => [row.status, 'exit ' + (row.exit ?? '?'), row.operation].join(' · '));
  return [decision.id + ' · ' + decision.candidate, ...details].join('\n');
}
export async function tui(c: Client, p: Project, id?: string) {
  requireThat(process.stdin.isTTY && process.stdout.isTTY);
  const en = (await c.call('config.get', {})).locale === 'en';
  // Reopening stdin between trust and chat can leave Windows waiting for a key on exit.
  await withReader(async (rl) => {
    if (!p.info.trusted) await configure(rl, c, p);
    await converse(rl, c, p, en, id);
  });
}
async function converse(rl: Reader, c: Client, p: Project, en: boolean, id?: string) {
  const project = p.id;
  const defaultTitle = en ? 'Conversation' : '会话';
  let session = id ? await p.conversations.open(id) : await p.conversations.create({ title: defaultTitle });
  let closing = false;
  const abort = new AbortController();
  const banner = () =>
    write(
      '\n\x1b[1;36m' +
        fit('  OmniOperatorCode    /    ' + p.info.path, process.stdout.columns - 2) +
        '\x1b[0m\n',
    );
  banner();
  const width = () => Math.max(25, (process.stdout.columns || 80) - 2);
  const empty = () => show(en ? '  No records yet.' : '  暂无记录');
  function showModel(s: Awaited<ReturnType<typeof modelSettings>>) {
    if (s)
      show(
        fit(
          '  ' +
            s.provider +
            '  ·  ' +
            s.model +
            '  ·  ' +
            (s.tokens || (en ? 'Unlimited' : '不限')) +
            ' tokens  ·  ' +
            (s.cost || (en ? 'Unlimited' : '不限')) +
            ' μUSD',
          width(),
        ),
      );
    else show(en ? '  No model configured · omnicode help' : '  模型未配置 · omnicode help');
  }
  const modelSettings = () => projectModel(c, p);
  showModel(await modelSettings());
  show(
    en
      ? 'Ask a question or use /plan · /help · /exit'
      : '直接输入问题，或使用 /plan 制定计划 · /help · /exit',
  );
  let panel: ReturnType<typeof import('./arcs.js').panel> | undefined;
  const prompt = () => {
    if (!closing) {
      rl.setPrompt('\x1b[36m' + (panel ? 'ARCS' : session.id.slice(0, 7)) + ' › \x1b[0m');
      rl.prompt(true);
    }
  };
  function update(text: string) {
    if (closing) return;
    write('\r\x1b[2K');
    show(text);
    prompt();
  }
  async function follow(run: Run, source: string) {
    let streamed = false;
    try {
      for await (const event of run.events(0, abort.signal)) {
        if (event.text && source === session.id) {
          streamed = true;
          update('  ' + event.text);
        }
      }
      const r = await run.status();
      update(
        '  ' +
          r.id.slice(0, 7) +
          ' · ' +
          r.state +
          (r.reason ? ' · ' + r.reason : '') +
          (source === session.id && !streamed && r.answer ? '\n' + r.answer : ''),
      );
    } catch (error) {
      if (!closing) update(fault(error));
    }
  }
  const stop = () => {
    closing = true;
    abort.abort();
    rl.close();
  };
  rl.once('SIGINT', stop);
  rl.once('close', () => {
    closing = true;
    abort.abort();
  });
  process.stdout.on('resize', banner);
  prompt();
  try {
    for await (const line of rl) {
      try {
        if (panel) {
          if (line.trim() === '/exit') break;
          if (!(await panel(line.trim()))) panel = undefined;
          prompt();
          continue;
        }
        const raw = commandLine(line);
        if (!raw) {
          prompt();
          continue;
        }
        const [op, arg, revision] = raw.split(/\s+/);
        if (op === '/exit') break;
        if (op === '/help') {
          const labels = en
            ? ['Chat', 'Sessions', 'Work', 'Approval', 'Evidence', 'Project']
            : ['对话', '会话', '任务', '审批', '验证', '项目'];
          const groups = [
            '/ask  /plan  /run  /history',
            '/new  /fork  /sessions  /use <id>',
            '/tasks  /workers  /follow <id>  /pause  /resume  /cancel',
            '/approvals  /approve <id> <rev>  /reject <id> <rev>',
            '/scan  /files  /diff  /tests  /check  /logs  /terminal <run> [generation]  /search  /draft  /save <rev> <text>\n/delivery apply|undo|commit <run>  /delivery approve|reject|resolve <ticket> <digest>  /delivery inspect <ticket>\n/delivery publish <run>  /delivery send|withdraw|reconcile|repair <ticket> <digest>',
            '/arcs  /arcs help  /interventions [run]  /usage  /settings  /doctor  /help  /exit',
          ];
          for (const [i, row] of groups.entries()) show('  ' + labels[i] + '    ' + row);
        } else if (op === '/new' || op === '/fork')
          session = await p.conversations.create({
            title: arg ?? defaultTitle,
            ...(op === '/fork' ? { parent: session.id } : {}),
          });
        else if (op === '/sessions') {
          const rows = await p.conversations.list();
          for (const row of rows)
            show(
              fit(
                (row.id === session.id ? '› ' : '  ') + row.id + '  ' + row.state + '  ' + row.title,
                width(),
              ),
            );
          if (!rows.length) empty();
        } else if (op === '/history') {
          const { history } = await session.get();
          if (!history.length) empty();
          for (const item of history)
            show('  ' + (en ? 'You' : '你') + '   ' + item.input + '\n  Main   ' + item.answer + '\n');
        } else if (op === '/use' && arg) session = await p.conversations.open(arg);
        else if (op === '/terminal' && arg)
          show(
            await operate(
              project,
              revision
                ? {
                    action: 'take',
                    run: arg,
                    owner: session.id,
                    generation: Number(revision),
                    key: randomUUID(),
                  }
                : { action: 'terminal', run: arg },
            ),
          );
        else if (op === '/delivery') show(await owner(project, raw.split(/\s+/).slice(1), randomUUID()));
        else if (op === '/draft') show(await operate(project, { action: 'draft', session: session.id }));
        else if (op === '/save' && arg)
          show(
            await operate(project, {
              action: 'save',
              session: session.id,
              key: randomUUID(),
              text: raw.split(/\s+/).slice(2).join(' '),
              revision: Number(arg),
            }),
          );
        else if (op === '/search' && arg)
          show(await operate(project, { action: 'search', query: raw.slice(8).trim(), after: 0 }));
        else if (op === '/tasks') {
          const rows = await c.call('runs.list', { project });
          if (!rows.length) empty();
          for (const row of rows)
            show(
              fit(
                '  ' + row.id + '  ' + row.mode + '  ' + row.state + (row.reason ? '  ' + row.reason : ''),
                width(),
              ),
            );
        } else if (op === '/follow' && arg) {
          const r = p.run(arg);
          const current = await r.status();
          requireThat(current.session === session.id, 'DENIED');
          void follow(r, current.session);
        } else if (op === '/workers') show(await c.call('workers.list', { project }));
        else if (op === '/arcs' && !arg)
          panel = (await import('./arcs.js')).panel(p, session.id, show, randomUUID);
        else if (op === '/arcs')
          show(
            await (await import('./arcs.js')).editor(
              p,
              arg,
              raw
                .slice(op.length)
                .trim()
                .slice(arg?.length ?? 0)
                .trim(),
              randomUUID(),
            ),
          );
        else if (op === '/interventions') show(await interventionView(p, arg));
        else if (op === '/usage') {
          const u = await c.call('usage.get', { project });
          show(
            '  ' +
              u.requests +
              (en ? ' requests · ' : ' 次请求 · ') +
              u.tokens +
              ' tokens · ' +
              u.cost +
              ' μUSD\n  ' +
              (en ? 'Reserved ' : '预留 ') +
              u.reserved +
              ' · ' +
              (en ? 'Unknown ' : '待核销 ') +
              u.unknown,
          );
        } else if (op === '/settings') showModel(await modelSettings());
        else if (op === '/doctor') show(await c.call('daemon.doctor', {}));
        else if (op === '/scan') show(await c.call('workspace.scan', { project }));
        else if (op === '/files') show(await c.call('workspace.list', { project, after: Number(arg ?? 0) }));
        else if (op === '/diff' || op === '/tests')
          show(await reviews(p, op === '/diff' ? 'diff' : 'tests', arg));
        else if (op === '/check') show(await p.checkpoint());
        else if (op === '/logs') show(await c.call('events.list', { project, after: Number(arg ?? 0) }));
        else if (op === '/approvals') show(await p.approvals());
        else if ((op === '/approve' || op === '/reject') && arg && revision) {
          const r = await p.decide(arg, Number(revision), op === '/approve' ? 'approve' : 'reject');
          void follow(p.run(r.id), r.session);
        } else if ((op === '/cancel' || op === '/pause' || op === '/resume') && arg) {
          const run = p.run(arg),
            status = await run.status();
          show(
            await run.control(
              op === '/cancel' ? 'cancel' : op === '/pause' ? 'pause' : 'resume',
              status.revision,
            ),
          );
        } else {
          const slash = raw.startsWith('/');
          requireThat(!slash || op === '/ask' || op === '/plan' || op === '/run');
          const run = await session.submit({
            mode: op === '/plan' ? 'plan' : op === '/run' ? 'build' : 'ask',
            text: slash ? raw.slice(op?.length).trim() : raw,
            requestKey: randomUUID(),
          });
          show('  ↳ ' + run.id);
          void follow(run, session.id);
        }
      } catch (e) {
        show(fault(e));
      }
      prompt();
    }
  } finally {
    process.stdout.off('resize', banner);
    stop();
  }
}
