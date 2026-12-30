import { fork, spawn } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test, vi } from 'vitest';
import { lab } from '../product/fixture.js';

const fixture = pathToFileURL(resolve('tests/web/window-fixture.mjs')).href;
const cli = resolve('interfaces/cli/dist/index.js');
const source = resolve('scripts/start-local.mjs');
const documents = (root: string) => readdirSync(root).filter((f) => /^web-open-.*\.html$/.test(f));

// Node fetch sends cors mode. Reproduce a top-level form navigation.
async function launch(origin: string, token: string, from: string) {
  const req = request(origin + '/launch', {
    method: 'POST',
    headers: {
      origin: from,
      'content-type': 'application/x-www-form-urlencoded',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
    },
  });
  const response = once(req, 'response');
  req.end('launch=' + token);
  const [res] = await response;
  let html = '';
  for await (const part of res) html += part;
  return { status: res.statusCode, cache: res.headers['cache-control'], html };
}

function start(root: string, cwd: string, args: string[], { fail = false, entry = cli, dialog = '' } = {}) {
  const child = spawn(process.execPath, ['--import', fixture, entry, ...args], {
    cwd,
    env: {
      ...process.env,
      OMNICODE_HOME: root,
      OMNI_TEST_PRIVATE: 'private',
      OMNI_TEST_DIALOG: dialog,
      OMNI_TEST_FAIL: fail ? '1' : '',
    },
    windowsHide: true,
    timeout: 30000,
  });
  let out = '',
    err = '';
  child.stdout.setEncoding('utf8').on('data', (text) => {
    out += text;
  });
  child.stderr.setEncoding('utf8').on('data', (text) => {
    err += text;
  });
  const done = once(child, 'close').then(([code]) => code);
  return {
    read: () => out,
    errors: () => err,
    write: (line: string) => child.stdin.write(line + '\r'),
    wait: (text: string) => vi.waitFor(() => expect(out, err).toContain(text), { timeout: 10000 }),
    done,
    async close() {
      if (child.exitCode === null) child.kill();
      await done;
    },
  };
}

test('the source start command opens the trusted project without input and can open it again', () =>
  lab(async ({ root, path }) => {
    const web = start(root, path, [], { entry: source });
    try {
      await web.wait('本机控制');
      expect(web.read()).toContain('正在打开浏览器 · 当前项目的完整工作台');
      expect(web.read()).not.toMatch(/输入 trust|配对|allow /);
      const { origin } = JSON.parse(readFileSync(join(root, 'web.json'), 'utf8'));
      expect(web.read()).toContain('工作台地址 · ' + origin);
      expect(documents(root)).toHaveLength(1);
      web.write('open');
      await vi.waitFor(() => expect(documents(root)).toHaveLength(2));
      const again = start(root, path, ['--project', path], { entry: source });
      expect(await again.done, again.errors()).toBe(0);
      expect(again.read()).toContain('完整工作台');
      expect(again.read()).toContain('工作台地址 · ' + origin);
      expect(again.read()).not.toMatch(/输入 trust|配对|allow /);
      expect(documents(root)).toHaveLength(3);
      const forwarded = start(root, path, ['--', '--project', path], { entry: source });
      const code = await forwarded.done;
      expect(
        code,
        JSON.stringify({
          error: forwarded.errors(),
          ownerRefused: web.read().includes('另一个终端的打开请求已失效'),
          registered: forwarded.read().includes('已复用本机工作台'),
          documents: documents(root).length,
        }),
      ).toBe(0);
      expect(forwarded.read()).toContain('已复用本机工作台');
      expect(documents(root)).toHaveLength(4);
      web.write('stop');
      expect(await web.done).toBe(0);
      expect(documents(root)).toHaveLength(0);
    } finally {
      await web.close();
    }
  }));

test(
  'first trust and a second desktop CLI open separate documents on the same gateway',
  () =>
    lab(async ({ root, path, client }) => {
      const first = path + ' 新项目';
      mkdirSync(first);
      const web = start(root, first, ['web']);
      try {
        await web.wait('本机控制');
        expect(web.read()).toContain(JSON.stringify(first));
        expect(web.read()).toContain('输入 trust');
        expect(documents(root)).toHaveLength(0);
        expect((await client.projects.open({ path: first })).info.trusted).toBe(false);
        web.write('trust');
        await web.wait('正在打开浏览器');
        expect(web.read()).toContain('完整工作台');
        expect(web.read()).not.toMatch(/配对|allow /);
        expect(web.errors()).toContain('web-window');
        expect((await client.projects.open({ path: first })).info.trusted).toBe(true);
        const entry = join(root, 'web.json');
        const original = readFileSync(entry, 'utf8');
        const { origin } = JSON.parse(original);
        const desktop = start(root, first, ['desktop', '--project', path]);
        expect(await desktop.done, desktop.errors()).toBe(0);
        expect(desktop.errors()).toContain('app-window');
        expect(desktop.read()).toContain('已复用本机工作台');
        expect(desktop.read()).toContain('完整工作台');
        expect(desktop.read()).not.toMatch(/配对|allow /);
        expect(readFileSync(entry, 'utf8')).toEqual(original);
        expect(await (await fetch(origin)).text()).not.toContain('omni-manual');
        expect(documents(root)).toHaveLength(2);
        for (const name of documents(root)) {
          const file = join(root, name);
          if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
          const source = readFileSync(file, 'utf8');
          expect(source).toContain('action="' + origin + '/launch"');
          const token = /value="([0-9a-f]{64})"/.exec(source)?.[1];
          if (!token) throw Error('No private launch field');
          const log = original + web.read() + desktop.read() + web.errors() + desktop.errors();
          expect(log).not.toContain(token);
          expect(log).not.toContain(name);
          expect((await launch(origin, token, origin)).status).toBe(403);
          const reply = await launch(origin, token, 'null');
          expect(reply.status).toBe(200);
          expect(reply.cache).toBe('no-store');
          expect(reply.html).toContain('name="omni-launch"');
          expect((await launch(origin, token, 'null')).status).toBe(401);
        }
        expect(documents(root)).toEqual([]);
        const next = path + ' 第三';
        mkdirSync(next);
        const extra = start(root, path, ['web', next]);
        try {
          await extra.wait('输入 trust');
          extra.write('trust');
          expect(await extra.done, extra.errors()).toBe(0);
          expect(extra.read()).toContain('完整工作台');
          expect(extra.read()).not.toMatch(/配对|allow /);
          expect(documents(root)).toHaveLength(1);
        } finally {
          await extra.close();
        }
        web.write('stop');
        expect(await web.done).toBe(0);
        expect(documents(root)).toEqual([]);
        expect(readdirSync(root).some((f) => f.startsWith('web-requests-'))).toBe(false);
      } finally {
        await web.close();
      }
    }),
  45000,
);

test('manual mode is explicit, keeps limited access available and does not auto-open', () =>
  lab(async ({ root, path }) => {
    const web = start(root, path, ['desktop', '--no-open']);
    try {
      await web.wait('本机控制');
      expect(documents(root)).toHaveLength(0);
      expect(web.read()).not.toContain('未能打开');
      const { origin } = JSON.parse(readFileSync(join(root, 'web.json'), 'utf8'));
      expect(web.read()).toContain(origin);
      expect(await (await fetch(origin)).text()).toContain('omni-manual');
      expect(
        (await fetch(origin + '/info', { headers: { 'X-Omni-Reconnect': '1' } })).headers.has(
          'X-Omni-Reconnect',
        ),
      ).toBe(false);
      web.write('pages');
      await web.wait('[]');
      web.write('stop');
      expect(await web.done).toBe(0);
    } finally {
      await web.close();
    }
  }));

test.each(['accept', 'cancel'])(
  'native browser confirmation can %s and never discloses a launch token',
  (dialog) =>
    lab(async ({ root, path }) => {
      const web = start(root, path, ['web'], { dialog });
      try {
        await web.wait('本机控制');
        const { origin, instance, build } = JSON.parse(readFileSync(join(root, 'web.json'), 'utf8'));
        const info = await fetch(origin + '/info', { headers: { 'X-Omni-Reconnect': '1' } });
        const nonce = info.headers.get('X-Omni-Reconnect');
        if (!nonce) throw Error('missing challenge');
        const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const send = (from: string, additional = {}) =>
          fetch(origin + '/workbench/v1', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              origin: from,
              'X-Omni-Confirm': nonce,
              ...additional,
            },
            body: JSON.stringify({
              version: '1.11.0',
              connection: randomUUID(),
              request: randomUUID(),
              instance,
              build,
              activity: false,
              body: {
                action: 'pair',
                publicKey: publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('hex'),
              },
            }),
          });
        expect((await send('null')).status).toBe(403);
        expect((await send(origin, { 'X-Omni-Reload': randomUUID() })).status).toBe(403);
        expect(web.errors()).not.toContain('native-browser');
        const response = await send(origin);
        expect(response.status).toBe(dialog === 'accept' ? 200 : 403);
        expect(response.headers.get('X-Omni-Direct')).toBe(dialog === 'accept' ? '1' : null);
        expect(await response.text()).not.toMatch(/projects|omni-launch|[a-f0-9]{64}/);
        expect((await send(origin)).status).toBe(401);
        expect(web.errors().match(/native-browser/g)).toHaveLength(1);
        expect(documents(root)).toHaveLength(1);
        expect(web.read() + web.errors()).not.toContain(nonce);
      } finally {
        await web.close();
      }
    }),
);

test('a failed automatic opener offers the private one-use file and prints only the public origin', () =>
  lab(async ({ root, path }) => {
    const web = start(root, path, ['web'], { fail: true });
    try {
      await web.wait('本机控制');
      expect(web.read()).not.toMatch(/配对|allow /);
      const { origin } = JSON.parse(readFileSync(join(root, 'web.json'), 'utf8'));
      expect(
        web
          .read()
          .split('\n')
          .filter((line) => line.includes('http://')),
      ).toEqual(['工作台地址 · ' + origin]);
      const url = web.read().match(/file:\/\/\S+/)?.[0];
      const [file] = documents(root);
      if (!file || !url) throw Error('Missing private window');
      expect(fileURLToPath(url)).toBe(join(root, file));
      expect(web.read()).not.toMatch(/[a-f0-9]{64}/);
      web.write('stop');
      expect(await web.done).toBe(0);
      expect(documents(root)).toHaveLength(0);
    } finally {
      await web.close();
    }
  }));

test('a replacement directory and a declined second launch cannot acquire trust or open a page', () =>
  lab(async ({ root, path, client }) => {
    const dir = path + ' initial';
    mkdirSync(dir);
    const web = start(root, path, ['web', '--project', dir]);
    try {
      await web.wait('输入 trust');
      renameSync(dir, dir + ' old');
      mkdirSync(dir);
      web.write('trust');
      await web.wait('操作无效');
      expect(documents(root)).toEqual([]);
      const other = path + ' declined';
      mkdirSync(other);
      const second = start(root, path, ['desktop', other]);
      try {
        await second.wait('输入 trust');
        second.write('no');
        expect(await second.done).toBe(4);
        expect((await client.projects.open({ path: other })).info.trusted).toBe(false);
        expect(documents(root)).toEqual([]);
      } finally {
        await second.close();
      }
    } finally {
      await web.close();
    }
  }));

test.each(['accept', 'cancel'] as const)(
  'new desktop project can %s in the native dialog without terminal input',
  (dialog) =>
    lab(async ({ root, path, client }) => {
      const first = path + ' GUI 工程';
      mkdirSync(first);
      const web = start(root, first, ['desktop'], { dialog });
      try {
        if (dialog === 'cancel') {
          expect(await web.done, web.errors()).toBe(0);
          expect(web.read()).toContain('已取消打开');
          expect(documents(root)).toHaveLength(0);
        } else {
          await web.wait('正在打开独立窗口');
          expect(documents(root)).toHaveLength(1);
          const other = path + ' 第二窗口';
          mkdirSync(other);
          for (const answer of ['cancel', 'accept']) {
            const second = start(root, other, ['web'], { dialog: answer });
            try {
              expect(await second.done, second.errors()).toBe(answer === 'cancel' ? 4 : 0);
              expect(second.errors()).toContain('native-trust');
              expect((await client.projects.open({ path: other })).info.trusted).toBe(answer === 'accept');
            } finally {
              await second.close();
            }
          }
          web.write('stop');
          expect(await web.done).toBe(0);
        }
        expect(web.errors()).toContain('native-trust');
        expect(web.read()).not.toMatch(/输入 trust|配对|allow /);
        expect((await client.projects.open({ path: first })).info.trusted).toBe(dialog === 'accept');
      } finally {
        await web.close();
      }
    }),
  35000,
);

function nativeHost(root: string, path?: string) {
  const child = fork(resolve('services/web/dist/app-entry.js'), path ? [path] : [], {
    env: { ...process.env, CI: '1', OMNICODE_HOME: root },
    execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    timeout: 15000,
  });
  const done = once(child, 'exit');
  const receive = async () => (await once(child, 'message'))[0];
  return {
    child,
    done,
    receive,
    async close() {
      if (child.connected) child.disconnect();
      await done;
    },
  };
}

test('a non-terminal host reuses the locked Web writer and cannot stop its owner or daemon', () =>
  lab(async ({ root, path, client }) => {
    const owner = nativeHost(root);
    try {
      const grant = await owner.receive();
      expect(grant).toMatchObject({ type: 'ready', owned: true });
      const reader = nativeHost(root, path);
      try {
        const borrowed = await reader.receive();
        expect(borrowed).toMatchObject({
          type: 'ready',
          owned: false,
          instance: grant.instance,
          origin: grant.origin,
          build: grant.build,
        });
        expect(borrowed.file).not.toBe(grant.file);
        const token =
          /name="launch" value="([a-f0-9]{64})"/.exec(readFileSync(borrowed.file, 'utf8'))?.[1] ?? '';
        expect((await launch(grant.origin, token, 'null')).status).toBe(200);
        expect((await launch(grant.origin, token, 'null')).status).not.toBe(200);
      } finally {
        await reader.close();
      }
      expect((await fetch(grant.origin + '/info')).ok).toBe(true);
    } finally {
      await owner.close();
    }
    expect(documents(root)).toEqual([]);
    expect(readdirSync(root)).not.toContain('web.json');
    expect(await client.call('daemon.status', {})).toHaveProperty('id');
  }));

test('native launch rejects a broken build record and still requires trust with a different build', () =>
  lab(async ({ root, path, client }) => {
    const project = path + '-untrusted';
    mkdirSync(project);
    const owner = nativeHost(root, path);
    try {
      const grant = await owner.receive();
      expect(grant).toMatchObject({ type: 'ready', owned: true });
      const entry = join(root, 'web.json');
      const record = JSON.parse(readFileSync(entry, 'utf8'));
      const before = documents(root);
      for (const build of ['invalid', 'a'.repeat(64)]) {
        const simulated = JSON.stringify({ ...record, build });
        writeFileSync(entry, simulated);
        const host = nativeHost(root, project);
        try {
          const first = await host.receive();
          if (build === 'invalid') {
            expect(first).toMatchObject({ type: 'failure', code: 'VERSION' });
          } else {
            expect(first).toMatchObject({ type: 'confirm', path: project });
            const failure = host.receive();
            host.child.send({ id: first.id, answer: false });
            expect(await failure).toMatchObject({ type: 'failure', code: 'CANCELLED' });
          }
        } finally {
          await host.close();
        }
        expect(readFileSync(entry, 'utf8')).toBe(simulated);
        expect(documents(root)).toEqual(before);
        expect((await client.projects.open({ path: project })).info.trusted).toBe(false);
      }
    } finally {
      await owner.close();
    }
  }));

test('native start never trusts a path argument or a directory swapped after confirmation', () =>
  lab(async ({ root, path, client }) => {
    for (const answer of [false, true]) {
      const project = resolve(path, '..', 'new-' + answer);
      mkdirSync(project);
      const host = nativeHost(root, project);
      try {
        const question = await host.receive();
        expect(question).toMatchObject({ type: 'confirm', path: project });
        if (answer) {
          renameSync(project, project + '-old');
          mkdirSync(project);
        }
        const failure = host.receive();
        host.child.send({ id: question.id, answer });
        expect(await failure).toMatchObject({ type: 'failure', code: answer ? 'CONFLICT' : 'CANCELLED' });
        expect(documents(root)).toEqual([]);
        if (!answer) expect((await client.projects.open({ path: project })).info.trusted).toBe(false);
      } finally {
        await host.close();
      }
    }
  }));
