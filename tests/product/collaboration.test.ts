import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import {
  type Collaboration,
  caseKinds,
  collaborate,
  edits,
  queries,
} from '@omnioperator/product-sdk/collaboration-v1';
import { expect, test } from 'vitest';
import { webEditor } from '../web/editor.js';
import { lab } from './fixture.js';

const until = 4000000000000;
const shape = JSON.stringify({
  type: 'object',
  properties: { field: { type: 'string' } },
  required: ['field'],
  additionalProperties: false,
});
const agreement = {
  id: 'api',
  version: '1.0.0',
  sources: ['public'],
  participants: ['a', 'b'],
  provider: ['support'],
  consumer: ['validate'],
  shared: [],
  events: ['changed'],
  lifecycle: ['start'],
  input: shape,
  output: shape,
  checks: ['compatibility'],
  migration: 'keep',
  declaration: 'a'.repeat(64),
};
const key = () => randomUUID().toString();

if (process.env['OMNI_WEB_TEST_FORMS'] === '1' && process.env['OMNI_WEB_FORMS_RESTART'] === '1')
  test('a lost local contract publication survives two restarts via read-only pages', async () => {
    const { recoverPublication } = await import('../web/publish-restart.js');
    await lab((ctx) => recoverPublication(ctx, agreement, until));
  }, 90000);

// Run the installed command with a synthetic terminal. Read each actual
// prompt instead of importing the private editor or duplicating its field list.
function terminal(root: string, cwd: string, form: boolean) {
  const fixture = pathToFileURL(resolve('tests/product/tty-fixture.mjs')).href;
  const child = spawn(process.execPath, ['--import', fixture, resolve('interfaces/cli/dist/index.js')], {
    cwd,
    env: { ...process.env, OMNICODE_HOME: root },
    timeout: process.platform === 'win32' ? 90000 : 25000,
    windowsHide: true,
  });
  const closed = once(child, 'close');
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  // The terminal holds cwd open on Windows. Its lifetime must be nested
  // inside lab(), including when a field or a result assertion fails.
  let pipeError: Error | undefined;
  child.stdin.on('error', (e) => {
    pipeError = e;
  });
  async function close() {
    if (child.exitCode === null && child.stdin.writable) child.stdin.write('/exit\r');
    const [status, signal] = await closed;
    expect({ status, signal, pipeError }).toEqual({ status: 0, signal: null, pipeError: undefined });
  }
  const send = (s: string) => child.stdin.write(s + '\r');
  async function read() {
    const line = await lines.next();
    if (line.done) throw Error('terminal exited');
    return stripVTControlCharacters(line.value).replace(/^(?:(?:ARCS|[a-f0-9]{7}) › )+/, '');
  }
  let ready = false;
  const submit = async (cmd: Collaboration) => {
    while (!ready) ready = (await read()).includes('/help · /exit');
    if (form) send('/arcs');
    send(form ? cmd.action : '/arcs ' + cmd.action + ' ' + JSON.stringify(cmd.data));
    for (;;) {
      const line = await read();
      if (
        /^(CONFLICT|DENIED|INVALID|REVIEW|UNAVAILABLE|FAILED|APPROVAL|BUDGET|VERSION|INTERRUPTED)$/.test(line)
      ) {
        if (form) send('/quit');
        throw Error(line);
      }
      const field = /^([a-zA-Z]+) · (文本|列表|整数|JSON 对象|true 或 false|用逗号[^·]+) · /.exec(line)?.[1];
      if (form && field) {
        const v = cmd.data[field];
        send(
          Array.isArray(v)
            ? v.length
              ? v.join(',')
              : '[]'
            : typeof v === 'object'
              ? JSON.stringify(v)
              : String(v ?? ''),
        );
      }
      if (line !== '{') continue;
      const block = [line];
      while (block.at(-1) !== '}') block.push(await read());
      const row = JSON.parse(block.join('\n'));
      expect(row.action).toBe(cmd.action);
      if ('result' in row) {
        if (form) send('/quit');
        return row.result;
      }
      expect(row.data).toEqual(cmd.data);
      expect(row.trust).toBe(cmd.trust);
      send('confirm');
    }
  };
  return { submit, close };
}

function withEditor(
  mode: string,
  check: (
    ctx: Parameters<Parameters<typeof lab>[0]>[0],
    driver?: ReturnType<typeof terminal>['submit'],
  ) => Promise<void>,
) {
  return lab(async (ctx) => {
    if (mode === 'browser') {
      const { browserEditor } = await import('../web/forms.js');
      const ui = await browserEditor(ctx.root, ctx.path);
      try {
        await check(ctx, ui.submit);
      } finally {
        await ui.close();
      }
      return;
    }
    const child =
      mode === 'ipc'
        ? undefined
        : mode === 'web'
          ? await webEditor(ctx.root, ctx.path)
          : terminal(ctx.root, ctx.path, mode === 'tui');
    try {
      await check(ctx, child?.submit);
    } finally {
      await child?.close();
    }
  });
}

test.each([
  'ipc',
  'command',
  'tui',
  'web',
  ...(process.env['OMNI_WEB_TEST_FORMS'] === '1' ? ['browser'] : []),
])(
  'the owner editor handles the whole relationship, negotiation, group, and handoff command surface via %s',
  (mode) =>
    withEditor(mode, async ({ p, root, client, path }, driver) => {
      const trust = p.info.revision;
      const actions = new Set<string>();
      const act = async (
        action: Collaboration['action'],
        data: Collaboration['data'] = {},
        request: string = key(),
      ) => {
        const command = { action, data, key: request, trust };
        const invoke = () => {
          if (driver) return driver(command);
          return collaborate(p.id, command, root);
        };
        const result = await invoke().catch((e) => {
          throw Error(action + ' ' + e.message, { cause: e });
        });
        actions.add(action);
        return result;
      };
      const propose = async (a: typeof agreement) => {
        const { id, fingerprint } = (await act('change', { agreement: a, until })) as {
          id: string;
          fingerprint: string;
        };
        return { id, fingerprint };
      };
      expect(await act('templates')).toMatchObject({
        levels: expect.any(Array),
        templates: expect.any(Array),
      });
      for (const id of ['a', 'b', 'c']) await act('subject', { id }, id);
      if (!driver) {
        await act('subject', { id: 'a' }, 'a');
        await expect(act('subject', { id: 'd' }, 'a')).rejects.toThrow();
        await expect(act('subject', { id: 'd', owner: 'forged' })).rejects.toThrow();
      }
      expect(await act('list')).toMatchObject({ total: 3 });
      if (mode === 'web') {
        for (const input of [
          '{"type":',
          '{"type":"object","properties":{"constructor":{"type":"string"}}}',
        ]) {
          await expect(propose({ ...agreement, input })).rejects.toThrow('change INVALID');
        }
        expect(await act('changes')).toEqual([]);
      }
      expect(await act('validate', { agreement })).toMatchObject({ result: 'compatible' });
      await act('impact', { agreement });
      const first = await propose(agreement);
      await act('publish', first);
      const rel = (await act('propose', {
        source: 'a',
        target: 'b',
        types: ['contract', 'dependency', 'synchronization'],
        topics: ['event'],
        contracts: ['api'],
        until,
      })) as { id: string };
      const id = rel.id;
      await act('activate', { id, revision: 1 });
      const web = mode === 'web' || mode === 'browser';
      await expect(act('suspend', { id, revision: 1 })).rejects.toThrow(web ? /CONFLICT/ : undefined);
      await act('suspend', { id, revision: 3 });
      await act('resume', { id, revision: 4 });
      expect(await act('relationship', { id })).toMatchObject({ state: 'active', revision: 5 });
      expect(await act('graph', { subject: 'a' })).toMatchObject({ subjects: ['a', 'b'] });
      await act('dependency', {
        relationship: id,
        provider: 'a',
        consumer: 'b',
        object: 'api',
        version: '1.0.0',
        required: 'mock-ready',
        mode: 'stage',
        alternatives: [],
        readiness: 'mock-ready',
      });
      expect(await act('dependencies', { subject: 'b', final: true })).toMatchObject([{ ready: false }]);
      const sync = (await act('sync', {
        relationship: id,
        recipient: 'b',
        deadline: until,
        topic: 'event',
        reference: 'api',
      })) as { id: string };
      expect(await act('ack', { id: sync.id })).toBe('accepted');
      const group = {
        id: 'team',
        members: ['a', 'b'],
        order: ['a', 'b'],
        contracts: ['api'],
        checks: ['review'],
        milestones: ['release'],
        revision: 1,
      };
      await act('group', group);
      await act('members', {
        group: { ...group, members: ['a', 'b', 'c'], order: ['a', 'b', 'c'], revision: 2 },
        revision: 1,
      });
      expect(await act('membership', { id: 'team' })).toMatchObject({ revision: 2 });
      const delivery = {
        group: 'team',
        inputs: ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64)],
        versions: ['1.0.0'],
        evidence: ['a', 'b', 'c'],
      };
      expect(await act('integrate', { delivery, revision: 2 })).toMatchObject({ accepted: false });
      const next = await propose({
        ...agreement,
        version: '2.0.0',
        output: JSON.stringify({ type: 'object', properties: {}, additionalProperties: false }),
        migration: 'upgrade',
      });
      expect(await act('changes')).toMatchObject(
        expect.arrayContaining([expect.objectContaining({ result: 'breaking' })]),
      );
      await expect(act('publish', next)).rejects.toThrow(web ? /APPROVAL/ : undefined);
      for (const subject of ['a', 'b', 'c'])
        await act('vote', {
          change: next.id,
          fingerprint: next.fingerprint,
          subject,
          decision: 'agree',
          reason: 'examined',
        });
      await expect(act('publish', next)).rejects.toThrow(web ? /APPROVAL/ : undefined);
      await act('approve', next);
      await act('publish', next);
      expect(await act('contract', { id: 'api', version: '1.0.0' })).toMatchObject({ version: '1.0.0' });
      const released = (await act('contract', { id: 'api', version: '2.0.0' })) as { digest: string };
      const changes = (await act('changes')) as {
        id: string;
        candidate: { digest: string };
        base?: string;
        state: string;
      }[];
      const before = changes.find((c) => c.id === first.id);
      expect(before?.state).toBe('published');
      expect(changes.find((c) => c.id === next.id)).toMatchObject({
        base: before?.candidate.digest,
        state: 'published',
        candidate: { digest: released.digest },
      });
      const session = (await p.conversations.create({ title: 'test' })).id;
      const mandate = { session, subject: 'b', relation: id, revision: 5, kinds: caseKinds };
      // Checkbox groups cannot encode duplicates. Exercise malformed lists at the protocol boundary.
      if (mode !== 'browser')
        await expect(act('intervene', { ...mandate, kinds: ['human', 'human'] })).rejects.toThrow();
      await act('intervene', mandate);
      expect(await act('pending', { session })).toMatchObject({ kinds: caseKinds, trust, relation: id });
      await act('intervene', { session, kinds: [] });
      expect(await act('pending', { session })).toBeNull();
      const obligation = { subject: 'a', relationship: id, reference: 'review' };
      await act('obligation', { ...obligation, state: 'open' });
      expect(await act('close', { id, revision: 5 })).toMatchObject({ state: 'closing' });
      await act('obligation', { ...obligation, state: 'fulfilled' });
      expect(await act('close', { id, revision: 6 })).toMatchObject({ state: 'closed' });
      expect(await act('history', { id })).toHaveLength(7);
      expect([...actions].sort()).toEqual([...queries, ...edits].sort());
      await p.trust(false);
      await expect(act('list')).rejects.toThrow();
      await (await client.projects.open({ path })).trust(true);
      await expect(
        collaborate(p.id, { action: 'list', data: {}, key: key(), trust }, root),
      ).rejects.toThrow();
      expect(
        await collaborate(
          p.id,
          { action: 'list', trust: (await p.status()).revision, key: key(), data: {} },
          root,
        ),
      ).toMatchObject({ total: 0 });
    }),
  // Each signed web action also rechecks the daemon and project around the IPC call.
  process.env['OMNI_WEB_TEST_FORMS'] === '1' || process.platform === 'win32' ? 90000 : 30000,
);
