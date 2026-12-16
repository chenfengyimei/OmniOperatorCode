import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { webProfile } from '@omnioperator/product-sdk/workbench-v1';
import { exclusive } from '@omnioperator/product-store';
import { chooseDirectory, pendingDirectory } from './directory.js';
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
    ensure(s.isFile() && s.nlink === 1 && s.size <= 1024);
    // A reused port must not be probed without a live profile writer.
    try {
      const unlock = exclusive(lock);
      unlock();
      output('Web · stale');
      return;
    } catch (error) {
      if (!(error instanceof Error && error.message === 'CONFLICT')) throw error;
    }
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
      invalidated: (id) =>
        output('项目入口已失效 ' + id + ' · 含此项目的旧页面已撤权，请核对目录与授信后重新加入。'),
      requestDirectory: () =>
        output('已配对的网页申请添加项目。请在此输入 pick 选取目录，或用 use 加入已信任目录。'),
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
    const lifetime = new AbortController();
    const end = () => {
      lifetime.abort();
      rl.close();
    };
    rl.once('close', () => lifetime.abort());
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
      let pending: ReturnType<typeof pendingDirectory> | undefined;
      async function add(path: string, confirmed: boolean, check?: (actual: string) => void) {
        try {
          let canonical = resolve(path);
          const info = await web.register(canonical, confirmed, (actual) => {
            ensure(!lifetime.signal.aborted);
            ensure(!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(actual));
            check?.(actual);
            canonical = actual;
          });
          output('项目 ' + info.id + ' · ' + canonical);
        } catch {
          output('未加入项目。请核对目录身份和授信状态。仅在确认目录可信后使用 trust 及完整路径。');
        }
      }
      await add(directory, trust);
      output('Web · ' + web.origin);
      output(
        '本机控制 · projects | pick | remove 项目编号 | use 路径 | trust 路径 | allow 配对码 read|chat|approval|collab|delivery|git|work [项目编号,项目编号] | pages | revoke 页面编号 | stop',
      );
      for await (const line of rl) {
        const words = line.trim().split(/\s+/);
        const [cmd, arg, mode = 'read', project, ...trailing] = words;
        try {
          if (cmd === 'stop' || lifetime.signal.aborted) break;
          if (cmd === 'pick') {
            pending = undefined;
            ensure(!arg);
            try {
              const folder = await chooseDirectory(lifetime.signal);
              if (lifetime.signal.aborted) break;
              if (!folder) {
                output('已取消选择，项目授权不变。');
                continue;
              }
              pending = pendingDirectory(folder, Date.now());
              output(
                '待确认目录 ' +
                  JSON.stringify(pending.path) +
                  ' · 90 秒内输入 use-picked ' +
                  pending.code +
                  ' 加入已信任目录，或 trust-picked ' +
                  pending.code +
                  ' 明确授信。输入 discard 放弃。',
              );
            } catch {
              if (lifetime.signal.aborted) break;
              output('目录选择器不可用。请用 use 完整路径加入已信任目录，或 trust 完整路径明确授信。');
            }
            continue;
          }
          if (cmd === 'discard') {
            pending = undefined;
            output('已放弃选择。');
            continue;
          }
          if (cmd === 'use-picked' || cmd === 'trust-picked') {
            const choice = pending;
            pending = undefined;
            ensure(choice && arg && words.length === 2);
            await add(choice.path, cmd === 'trust-picked', choice.confirm(arg, Date.now()));
            continue;
          }
          const selected = web.localProjects();
          if (cmd === 'remove') {
            ensure(arg && selected.has(arg) && words.length === 2);
            web.forget(arg);
            output('已移除入口，包含该项目的页面须重新配对。本机项目信任与数据保留。');
            continue;
          }
          if (cmd === 'projects') {
            for (const [id, path] of selected) output(id + ' · ' + path);
            continue;
          }
          if (cmd === 'pages') {
            output(JSON.stringify(web.list()));
            continue;
          }
          if (cmd === 'revoke') {
            if (!arg || words.length !== 2) {
              output('未撤销。请用 pages 核对，每次输入 revoke 和一个完整页面编号。');
            } else if (!web.list().some((row) => row.id === arg) || !web.revoke(arg)) {
              output('未撤销。未找到该页面或授权已失效。请用 pages 核对 id，不要使用配对码。');
            } else {
              output('已撤销页面');
            }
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
      lifetime.abort();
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
