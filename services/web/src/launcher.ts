import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { webProfile } from '@omnioperator/product-sdk/workbench-v1';
import { exclusive } from '@omnioperator/product-store';
import { startWeb } from './gateway.js';
import { ensure, type Mode } from './security.js';

export async function launchWeb(options: {
  action: string;
  directory: string;
  trust: boolean;
  assets: string;
  output: (s: string) => void;
}) {
  const { action, directory, trust, assets, output } = options;
  const root = webProfile(),
    lock = join(root, 'web.lock'),
    entry = join(root, 'web.json');
  if (action === 'stop' || action === 'status') {
    const s = lstatSync(entry, { throwIfNoEntry: false });
    if (!s) {
      output('Web · stopped');
      return;
    }
    ensure(s.isFile() && s.size <= 1024);
    const { origin, instance } = JSON.parse(readFileSync(entry, 'utf8')) as {
      origin: string;
      instance: string;
    };
    ensure(/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin) && /^[a-f0-9-]{36}$/.test(instance));
    const info = (await fetch(origin + '/info', { redirect: 'error', signal: AbortSignal.timeout(1500) })
      .then((r) => r.json())
      .catch(() => null)) as { instance: string } | null;
    if (!info || instance !== info.instance) {
      output('Web · stale');
      return;
    }
    if (action === 'status') {
      output(origin);
      return;
    }
    // Requests to stop the gateway are never accepted over HTTP.
    writeFileSync(join(root, 'web-stop-' + instance), 'stop', { flag: 'wx', mode: 0o600 });
    for (let i = 0; i < 80; i++) {
      if (!lstatSync(entry, { throwIfNoEntry: false })) {
        output('Web · stopped');
        return;
      }
      await wait(100);
    }
    throw Error('REVIEW');
  }
  ensure(!action || action === 'start', 'INVALID');
  const release = exclusive(lock);
  try {
    const web = await startWeb({
      root,
      assets,
      notice: (code) =>
        output(
          '核对网页上的配对码 ' +
            code +
            ' · 输入 allow ' +
            code +
            ' read 或 allow ' +
            code +
            ' work（含审批、写回和本地提交）',
        ),
    });
    const stop = join(root, 'web-stop-' + web.instance);
    const rl = createInterface({ input: process.stdin, terminal: !!process.stdin.isTTY });
    const end = () => rl.close();
    const check = setInterval(() => {
      if (lstatSync(stop, { throwIfNoEntry: false })) end();
    }, 300);
    process.once('SIGTERM', end);
    process.once('SIGINT', end);
    try {
      const temp = entry + '.' + web.instance;
      writeFileSync(temp, JSON.stringify({ origin: web.origin, instance: web.instance }), {
        mode: 0o600,
        flag: 'wx',
      });
      renameSync(temp, entry);
      const selected = new Map<string, string>();
      async function add(path: string, confirmed: boolean) {
        try {
          const info = await web.register(resolve(path), confirmed);
          selected.set(info.id, resolve(path));
          output('项目 ' + info.id + ' · ' + resolve(path));
        } catch {
          output('未加入项目。核对目录后可输入 trust 及完整路径来建立信任。');
        }
      }
      await add(directory, trust);
      output('Web · ' + web.origin);
      output(
        '本机控制 · projects | use 路径 | trust 路径 | allow 配对码 read|chat|approval|collab|delivery|git|work [项目编号,项目编号] | pages | revoke 页面编号 | stop',
      );
      for await (const line of rl) {
        const [cmd, arg, mode = 'read', project, ...trailing] = line.trim().split(/\s+/);
        try {
          if (cmd === 'stop') break;
          if (cmd === 'projects') {
            for (const [id, path] of selected) output(id + ' · ' + path);
            continue;
          }
          if (cmd === 'pages') {
            output(JSON.stringify(web.list()));
            continue;
          }
          if (cmd === 'revoke') {
            ensure(arg);
            web.revoke(arg);
            output('已撤销页面');
            continue;
          }
          if (cmd === 'use' || cmd === 'trust') {
            ensure(arg);
            await add(line.trim().slice(cmd.length).trim(), cmd === 'trust');
            continue;
          }
          ensure(
            cmd === 'allow' &&
              arg &&
              ['read', 'work', 'approval', 'delivery', 'chat', 'collab', 'git'].includes(mode),
          );
          ensure(!trailing.length && (project || selected.size === 1));
          const ids = project ? project.split(',') : [...selected.keys()];
          ensure(ids.length <= 16 && ids.every((id) => selected.has(id)) && new Set(ids).size === ids.length);
          web.allow(arg, mode as Mode, ids);
          output('授权完成 · ' + mode);
        } catch {
          output('操作无效、已超时或需指定项目编号。');
        }
      }
    } finally {
      clearInterval(check);
      process.off('SIGINT', end);
      process.off('SIGTERM', end);
      rl.close();
      await web.close();
      rmSync(stop, { force: true });
      rmSync(entry, { force: true });
    }
  } finally {
    release();
  }
}
