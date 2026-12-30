import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { connect } from '@omnioperator/product-sdk';
import { webProfile } from '@omnioperator/product-sdk/workbench-v1';
import { exclusive } from '@omnioperator/product-store';
import { engineChange, ensureDefault, windowsEngine } from './bootstrap.js';
import { localTarget, openWindow, prepareWindow } from './desktop.js';
import {
  type DesktopDialog,
  chooseDirectory,
  chooseEngine,
  confirmBrowser,
  confirmPowerShell,
  confirmStart,
  directories,
  engineRegistration,
  pendingDirectory,
} from './directory.js';
import { startWeb } from './gateway.js';
import { documentPath, inbox, requestWindow, windowRequests } from './reopen.js';
import { ensure, type Mode } from './security.js';

const trustPrompt = (path: string) =>
  '首次使用，请核对目录 ' +
  JSON.stringify(path) +
  '。信任后允许本机索引、使用全局模型并在完整工作台启动时恢复。90 秒内输入 trust 确认。';
async function present(target: ReturnType<typeof localTarget>, file: string, output: Options['output']) {
  let offered = false;
  const fallback = () => {
    // The file is the same one-use grant that the automatic opener received.
    // Never mint a second document or print an already redeemed entry.
    if (offered || !existsSync(file)) return;
    offered = true;
    const href = pathToFileURL(file).href;
    output(
      '自动打开未完成。请点击下面的一次性工作台入口，或在此终端输入 open 重试。入口自启动起 90 秒内有效。',
    );
    output(href);
  };
  if (!(await openWindow(target, file))) return fallback();
  output((target?.app ? '正在打开独立窗口' : '正在打开浏览器') + ' · 当前项目的完整工作台');
  // The OS accepting a launch does not mean a browser handled the file.
  // Offer the same document if it hasn't been redeemed. Never mint a second grant.
  setTimeout(() => {
    if (existsSync(file)) fallback();
  }, 5000).unref();
}

function readEntry(entry: string) {
  const s = lstatSync(entry, { throwIfNoEntry: false });
  if (!s) return;
  ensure(s.isFile() && s.nlink === 1 && s.size <= 1024);
  const { origin, instance, build } = JSON.parse(readFileSync(entry, 'utf8')) as {
    origin: string;
    instance: string;
    build?: string;
  };
  ensure(/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin) && /^[a-f0-9-]{36}$/.test(instance));
  return { origin, instance, build };
}

async function reopen(
  root: string,
  entry: string,
  options: Options,
  target: ReturnType<typeof localTarget>,
): Promise<'opened' | 'private'> {
  const { directory, output, assets, native } = options;
  // A racing writer may still be starting the daemon. Do not probe a
  // possibly recycled port. Only the live writer can answer a fresh marker.
  let current = readEntry(entry);
  for (let i = 0; i < 60 && !current; i++) {
    await wait(50);
    current = readEntry(entry);
  }
  ensure(current, 'CONFLICT');
  const { instance, build } = current;
  const requested = JSON.parse(readFileSync(join(assets, 'manifest.json'), 'utf8')).build;
  if (native) {
    // A native window can serve its own verified assets without claiming
    // the shared launcher. Never borrow a grant from a different build.
    ensure(typeof build === 'string' && /^[a-f0-9]{64}$/.test(build), 'VERSION');
    ensure(typeof requested === 'string' && /^[a-f0-9]{64}$/.test(requested), 'VERSION');
    if (build !== requested) return 'private';
  }
  if (!build || build !== requested) {
    output('旧版工作台仍在运行。请保存编辑，在原终端输入 stop，再重新运行启动命令。');
    throw Error('VERSION');
  }
  ensure(lstatSync(inbox(root, instance), { throwIfNoEntry: false })?.isDirectory(), 'CONFLICT');
  const client = await connect({ root, start: false });
  try {
    const project = await client.projects.open({ path: directory });
    let info = project.info;
    const selected = pendingDirectory(directory, Date.now());
    ensure(selected.path === info.path);
    if (!info.trusted) {
      if (native) {
        if (!(await native.confirm(selected.path)) || native.signal.aborted) throw Error('CANCELLED');
      } else if (!options.trust) {
        const rl = createInterface({ input: process.stdin, output: process.stdout, historySize: 0 });
        const abort = new AbortController();
        rl.once('close', () => abort.abort());
        try {
          const choice = target ? await confirmStart(selected.path, abort.signal) : undefined;
          ensure(!abort.signal.aborted && choice !== false);
          if (choice === undefined) {
            output(trustPrompt(selected.path));
            const answer = await rl
              .question('', {
                signal: AbortSignal.any([abort.signal, AbortSignal.timeout(90000)]),
              })
              .catch(() => '');
            ensure(answer.trim() === 'trust');
          }
        } finally {
          rl.close();
        }
      }
      const check = selected.confirm(selected.code, Date.now());
      info = await project.trust(true);
      check(info.path);
    }
    ensure(info.trusted && info.id === project.id && info.path === selected.path);
    const file = await requestWindow(root, instance, info.id, info.revision);
    try {
      output('已复用本机工作台 · ' + selected.path);
      output('工作台地址 · ' + current.origin);
      if (native) {
        native.signal.throwIfAborted();
        native.present({ file, origin: current.origin, instance, build, owned: false });
      } else await present(target, file, output);
      return 'opened';
    } catch {
      rmSync(file, { force: true });
      output('未能打开窗口。请核对项目与本机档案权限后重新启动。');
      throw Error('UNAVAILABLE');
    }
  } finally {
    client.close();
  }
}

type Native = {
  panel: DesktopDialog;
  signal: AbortSignal;
  confirm(path: string): Promise<boolean>;
  present(grant: { file: string; origin: string; instance: string; build: string; owned: boolean }): void;
  invalidate(): void;
  stopping(): void;
};

type Options = {
  native?: Native;
  action: string;
  directory: string;
  trust: boolean;
  open?: 'web' | 'desktop' | 'manual';
  assets: string;
  output: (s: string) => void;
};
export async function launchWeb(options: Options) {
  const { action, directory, trust, assets, output, native } = options;
  if (native) {
    ensure(action === 'start' && !trust && !options.open, 'INVALID');
    native.signal.throwIfAborted();
  }
  ensure(!action || ['start', 'status', 'stop'].includes(action), 'INVALID');
  const root = webProfile(),
    lock = join(root, 'web.lock'),
    entry = join(root, 'web.json');
  if (action === 'stop' || action === 'status') {
    const current = readEntry(entry);
    if (!current) {
      output('Web · stopped');
      return;
    }
    // A reused port must not be probed without a live profile writer.
    try {
      const unlock = exclusive(lock);
      unlock();
      output('Web · stale');
      return;
    } catch (error) {
      if (!(error instanceof Error && error.message === 'CONFLICT')) throw error;
    }
    const { origin, instance } = current;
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
  const target = native ? undefined : localTarget(options.open === 'desktop');
  const manual = options.open === 'manual';
  let release: (() => void) | undefined;
  try {
    release = exclusive(lock);
  } catch (error) {
    if (manual || !(error instanceof Error && error.message === 'CONFLICT')) throw error;
    if ((await reopen(root, entry, options, target)) === 'opened') return;
    ensure(native, 'VERSION');
    native.signal.throwIfAborted();
  }
  const shared = !!release;
  async function prepareEnvironment() {
    let unlock: () => void;
    try {
      unlock = exclusive(join(root, 'build-default.lock'));
    } catch (error) {
      if (error instanceof Error && error.message === 'CONFLICT') return;
      throw error;
    }
    try {
      await ensureDefault(root, engineRegistration, output);
    } finally {
      unlock();
    }
  }
  try {
    const web = await startWeb({
      root,
      assets,
      ...(shared && !manual && (target || native)
        ? {
            confirmBrowser: (origin, code, paths, signal) =>
              confirmBrowser(origin, code, paths, signal, native?.panel),
          }
        : {}),
      invalidated: (id) => {
        native?.invalidate();
        output('项目入口已失效 ' + id + ' · 含此项目的旧页面已撤权，请核对目录与授信后重新加入。');
      },
      directories: directories(native?.panel),
      async selectEngine(signal, target) {
        const change = engineChange(root);
        const selected =
          target === 'windows'
            ? (await confirmPowerShell(signal, native?.panel)) && windowsEngine(root, engineRegistration)
            : await chooseEngine(signal, native?.panel, target);
        if (!selected) return;
        return {
          path: selected.path,
          commit() {
            const unlock = exclusive(join(root, 'build-default.lock'));
            try {
              ensure(!signal.aborted, 'INTERRUPTED');
              change(selected.read, target);
            } finally {
              unlock();
            }
          },
        };
      },
      requestDirectory: () => output('网页申请添加项目。请在此输入 pick 选取目录，或用 use 加入已信任目录。'),
      ...(manual
        ? {
            notice: (code: string) =>
              output(
                '核对网页上的配对码 ' + code + ' · 输入 allow ' + code + ' read 或 allow ' + code + ' work',
              ),
          }
        : {}),
    });
    const stop = join(root, 'web-stop-' + web.instance);
    const rl = native
      ? undefined
      : createInterface({
          input: process.stdin,
          output: process.stdout,
          terminal: !!process.stdin.isTTY,
          historySize: 0,
        });
    // Subscribe before any await. A wrapper may close stdin during project
    // registration, and a late iterator would miss the close event.
    const commands = rl?.[Symbol.asyncIterator]();
    const prepare = (id: string, file: string) =>
      prepareWindow(file, web.origin, (cleanup) => web.prepareLaunch(id, cleanup), output);
    let requests: ReturnType<typeof windowRequests> | undefined;
    const lifetime = new AbortController();
    const end = () => {
      lifetime.abort();
      rl?.close();
    };
    native?.signal.addEventListener('abort', end, { once: true });
    if (native?.signal.aborted) end();
    // A source checkout is also launched by desktop wrappers and automation
    // with stdin already closed. In that mode the gateway must stay alive and
    // be controlled by its stop marker or SIGTERM instead of treating EOF as
    // a failed startup.
    if (process.stdin.isTTY) rl?.once('close', () => lifetime.abort());
    let check: NodeJS.Timeout | undefined;
    process.once('SIGTERM', end);
    process.once('SIGINT', end);
    try {
      if (shared) {
        requests = windowRequests(root, web.instance, web.registerTrusted, prepare);
        const temp = entry + '.' + web.instance;
        writeFileSync(
          temp,
          JSON.stringify({ origin: web.origin, instance: web.instance, build: web.build }),
          {
            mode: 0o600,
            flag: 'wx',
          },
        );
        renameSync(temp, entry);
        check = setInterval(() => {
          if (lstatSync(stop, { throwIfNoEntry: false })) end();
          else if (!lifetime.signal.aborted)
            void requests?.poll().catch(() => output('另一个终端的打开请求已失效，请核对项目与授信。'));
        }, 300);
      }
      let pending: ReturnType<typeof pendingDirectory> | undefined;
      let auto = !manual;
      let preferred: string | undefined;
      let initial: ReturnType<typeof pendingDirectory> | undefined;
      async function open(id: string) {
        let cancel: (() => void) | undefined;
        try {
          const file = documentPath(root, randomUUID());
          cancel = prepare(id, file);
          if (native) {
            native.signal.throwIfAborted();
            native.present({
              file,
              origin: web.origin,
              instance: web.instance,
              build: web.build,
              owned: true,
            });
          } else await present(target, file, output);
          preferred = id;
          if (!manual) output('工作台地址 · ' + web.origin);
        } catch {
          cancel?.();
          if (native) throw Error('UNAVAILABLE');
          output('未能打开本机窗口。请核对项目与本机档案权限后输入 open。');
        }
      }
      async function add(
        path: string,
        confirmed: boolean,
        check?: (actual: string) => void,
        startup = false,
      ) {
        let actualPath: string | undefined;
        try {
          let canonical = resolve(path);
          const info = await web.register(canonical, confirmed, (actual, trusted) => {
            ensure(!lifetime.signal.aborted);
            ensure(!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(actual));
            check?.(actual);
            canonical = actual;
            actualPath = trusted ? undefined : actual;
          });
          output('项目 ' + info.id + ' · ' + canonical);
          if (auto && !lifetime.signal.aborted) {
            auto = false;
            initial = undefined;
            if (shared && (target || native) && !process.env['CI']) {
              // Preparation records its state before the first asynchronous
              // check. Let the workbench open while the installer continues.
              void prepareEnvironment().catch(() => output('无法读取构建设置。请核对本机档案权限。'));
            }
            await open(info.id);
          }
        } catch {
          if (auto && !confirmed && actualPath && !check) {
            try {
              initial = pendingDirectory(resolve(path), Date.now());
              ensure(initial.path === actualPath);
              if (!target || !startup) output(trustPrompt(initial.path));
              return;
            } catch {
              initial = undefined;
            }
          }
          if (native) throw Error('UNAVAILABLE');
          output('未加入项目。请核对目录身份和授信状态。仅在确认目录可信后使用 trust 及完整路径。');
        }
      }
      await add(directory, trust, undefined, true);
      if ((target || native) && initial) {
        const first = initial;
        const decision = native
          ? await native.confirm(first.path)
          : await confirmStart(first.path, lifetime.signal);
        if (decision === undefined) output(trustPrompt(first.path));
        else {
          initial = undefined;
          if (decision) await add(first.path, true, first.confirm(first.code, Date.now()));
          else {
            if (native) throw Error('CANCELLED');
            output('已取消打开，项目未授信。');
            return;
          }
        }
      }
      if (!commands) {
        if (!lifetime.signal.aborted)
          await new Promise<void>((done) =>
            lifetime.signal.addEventListener('abort', () => done(), { once: true }),
          );
        return;
      }
      if (manual) output('Web · ' + web.origin);
      output('本机控制 · 保持此终端开启。输入 open 新开窗口，help 查看命令，stop 关闭网关。');
      for await (const line of commands) {
        const words = line.trim().split(/\s+/);
        const [cmd, arg, mode = 'read', project, ...trailing] = words;
        try {
          if (cmd === 'stop' || lifetime.signal.aborted) return;
          if (!cmd) continue;
          if (cmd === 'help') {
            output('open [项目编号] | projects | pick | remove 项目编号 | use 路径 | trust 路径');
            if (manual)
              output('allow 配对码 read|chat|approval|collab|delivery|git|work [项目编号,项目编号]');
            output('pages | revoke 页面编号 | stop');
            continue;
          }
          const first = initial;
          initial = undefined;
          if (cmd === 'trust' && !arg && first) {
            await add(first.path, true, first.confirm(first.code, Date.now()));
            continue;
          }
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
          if (cmd === 'open') {
            if (!arg && (!selected.size || (manual && selected.size !== 1))) {
              output(
                selected.size
                  ? '请用 projects 查看项目，再输入 open 项目编号。'
                  : '请先使用 pick 选择项目或用 use 加入已信任目录。',
              );
              continue;
            }
            const id =
              arg ?? (preferred && selected.has(preferred) ? preferred : selected.keys().next().value);
            ensure(words.length <= 2 && id && selected.has(id));
            await open(id);
            continue;
          }
          if (cmd === 'remove') {
            ensure(arg && selected.has(arg) && words.length === 2);
            web.forget(arg);
            output(
              '已移除入口，包含该项目的页面已撤权。本机项目信任与数据保留，下次启动会恢复。永久停止恢复请在对应目录运行 omnicode project revoke。',
            );
            continue;
          }
          if (cmd === 'projects') {
            for (const [id, path] of selected) output(id + ' · ' + path);
            continue;
          }
          if (cmd === 'pages') {
            const pages = web.list();
            output(
              JSON.stringify(manual ? pages : pages.map(({ id, claimed, mode }) => ({ id, claimed, mode }))),
            );
            continue;
          }
          if (cmd === 'revoke') {
            if (!arg || words.length !== 2) {
              output('未撤销。请用 pages 核对，每次输入 revoke 和一个完整页面编号。');
            } else if (!web.list().some((row) => row.id === arg) || !web.revoke(arg)) {
              output('未撤销。未找到该页面或授权已失效。请用 pages 核对完整 id。');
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
            manual &&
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
      if (!process.stdin.isTTY && !lifetime.signal.aborted)
        await new Promise<void>((resolve) =>
          lifetime.signal.addEventListener('abort', () => resolve(), { once: true }),
        );
    } finally {
      lifetime.abort();
      clearInterval(check);
      process.off('SIGINT', end);
      process.off('SIGTERM', end);
      native?.signal.removeEventListener('abort', end);
      rl?.close();
      native?.stopping();
      await web.close();
      requests?.close();
      if (shared) {
        rmSync(stop, { force: true });
        rmSync(entry, { force: true });
      }
    }
  } finally {
    release?.();
  }
}
