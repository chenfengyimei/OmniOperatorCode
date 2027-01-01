import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import {
  branchPage,
  buildOptions,
  clearPreview,
  candidateFileLimit,
  candidateLimits,
  extendedCandidateFileLimit,
  extendedCandidateLimits,
  developmentTeam,
  descriptions,
  type Envelope,
  latestWebVersion,
  webMinor,
  webVersions,
  envelope,
  modelScope,
  personalProfile,
  readiness,
  reply,
  replyFile,
  sessionDirectory,
  threadPage,
  threadPage49,
  threadPage53,
  threadPage36,
  toolTrace,
  type WebCommand,
  workbenchRequest,
  workerStep,
  workerStep37,
  workerThread37,
  workerThread46,
  toolTrace37,
  workerThread,
} from '@omnioperator/wb-contracts';
import { negotiate } from '@omnioperator/workbench-client';
import { decode, pairing } from '@omnioperator/web-gateway';
import { expect, test } from 'vitest';

const build = 'a'.repeat(64),
  origin = 'http://127.0.0.1:53211';
type Shape = {
  type?: string;
  const?: string;
  pattern?: string;
  minimum?: number;
  minLength?: number;
  enum?: string[];
  items?: Shape;
  properties?: Record<string, Shape>;
};
function example(s: Shape): unknown {
  if (s.const) return s.const;
  if (s.enum) return s.enum[0];
  if (s.type === 'object')
    return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, example(v)]));
  if (s.type === 'array' && s.items) return [example(s.items)];
  if (s.type === 'boolean') return true;
  if (s.type === 'integer') return s.minimum ?? 0;
  if (s.pattern?.startsWith('^04')) return '04' + '0'.repeat(128);
  if (s.pattern?.includes('{8,512}')) return 'test-only';
  if (s.pattern?.includes('{64}')) return build;
  if (s.pattern?.includes('{12}')) return randomUUID();
  if (s.pattern?.includes('{1,6}')) return '1.0.0';
  return 'x'.repeat(s.minLength ?? 1);
}
function command(body: unknown) {
  return {
    version: '1.0.0',
    build,
    instance: randomUUID(),
    connection: randomUUID(),
    request: randomUUID(),
    activity: false,
    body,
  };
}
test('WB 1.42 accepts native Windows and the optional bridge but rejects unregistered platforms', () => {
  const view = {
    stamp: 'a'.repeat(64),
    index: 0,
    engine: 'registered',
    source: 'none',
    files: [],
    writable: [],
    check: null,
    changed: false,
    busy: false,
  };
  for (const platform of ['windows', 'wsl2'])
    expect(buildOptions({ ...view, platform }).platform).toBe(platform);
  expect(() => buildOptions({ ...view, platform: 'cmd' })).toThrow('INVALID');
});

test('WB advertises only registered wire versions, and the shared client chooses the newest supported one', () => {
  expect(Object.isFrozen(webVersions)).toBe(true);
  expect(webVersions.at(-1)).toBe(latestWebVersion);
  expect(negotiate(webVersions)).toBe(latestWebVersion);
  for (const [minor, version] of webVersions.entries()) {
    const input = { ...command({ action: 'open' }), version };
    expect(webMinor(version)).toBe(minor);
    expect(envelope(input)).toEqual(input);
    if (minor < 8) expect(() => negotiate([version])).toThrow('VERSION');
    else expect(negotiate(['2.0.0', '1.8.0', version])).toBe(version);
  }
  for (const version of ['1.08.0', '1.9', '1.9.1', '1.8.0 ', '1.999.0', '2.0.0', '__proto__']) {
    expect(() => webMinor(version)).toThrow('INVALID');
    expect(() => envelope({ ...command({ action: 'open' }), version })).toThrow('INVALID');
    expect(() => negotiate([version])).toThrow('VERSION');
  }
});

test('WB 1.54 expands candidate capacity without changing the frozen 1.53 wire', () => {
  expect(candidateFileLimit).toBe(16384);
  expect(candidateLimits).toEqual({ files: 16384, fileBytes: 64 * 1024 * 1024, bytes: 512 * 1024 * 1024 });
  expect(extendedCandidateFileLimit).toBe(65536);
  expect(extendedCandidateLimits).toEqual({
    files: 65536,
    fileBytes: 256 * 1024 * 1024,
    bytes: 2 * 1024 * 1024 * 1024,
  });
  const files = Array.from({ length: candidateFileLimit + 1 }, (_, index) => index);
  const base = {
    action: 'configureBuild' as const,
    key: randomUUID(),
    stamp: build,
    files,
    writable: [0],
    check: 0,
    duration: 'hour' as const,
    terminal: true,
  };
  const request = { ...command(base), version: '1.54.0' };
  expect(envelope(request)).toEqual(request);
  expect(() => envelope({ ...request, version: '1.53.0' })).toThrow('INVALID');
});

test.each(descriptions())(
  '$protocol $action is closed, versioned and scoped',
  ({ schema, write, action }) => {
    const body = example(schema as Shape) as WebCommand;
    if (body.action === 'setBudget') {
      const zero = { ...command(body), version: '1.47.0' };
      expect(envelope(zero)).toEqual(zero);
      expect(() => envelope({ ...zero, version: '1.46.0' })).toThrow('INVALID');
      for (const patch of [{ tokens: -1 }, { cost: 0.2 }, { rate: 0 }, { tokens: Number.MAX_SAFE_INTEGER }])
        expect(() => envelope({ ...zero, body: { ...body, ...patch } })).toThrow('INVALID');
      // Use a representable policy for the historical version matrix below.
      Object.assign(body, { tokens: 1, cost: 1, previous: { tokens: 1, cost: 1, rate: 1 } });
    }
    const current = { ...command(body), version: '1.34.0' };
    const longVersion = { ...current, version: '1.36.0' };
    const paged = { ...current, version: '1.37.0' };
    if (
      body.action === 'chooseEngine' ||
      body.action === 'configureBuild' ||
      body.action === 'buildOptions'
    ) {
      const latest = { ...current, version: '1.45.0' };
      expect(envelope(latest)).toEqual(latest);
      expect(() => envelope({ ...latest, version: '1.44.0' })).toThrow('INVALID');
      const field =
        body.action === 'chooseEngine'
          ? 'target'
          : body.action === 'configureBuild'
            ? 'terminal'
            : 'includeTerminal';
      for (const bad of ['cmd.exe', 'bash', '/tmp', false, null])
        expect(() => envelope({ ...latest, body: { ...body, [field]: bad } })).toThrow('INVALID');
      if (body.action === 'chooseEngine') {
        for (const target of ['windows', 'wsl2'])
          expect(envelope({ ...latest, body: { ...body, target } }).body).toMatchObject({ target });
        delete body.target;
      } else if (body.action === 'configureBuild') delete body.terminal;
      else delete body.includeTerminal;
      expect(envelope({ ...latest, version: '1.44.0' }).body).toEqual(body);
    }
    if (body.action.startsWith('external') || body.action === 'submit') {
      if (body.action === 'externalSourceSave') {
        body.path = '/hooks/site';
        body.schedule = '09:15';
        body.secret = 'test-only-signing-secret';
        const gitee = { ...current, version: '1.48.0', body: { ...body, adapter: 'gitee', kind: 'gitee' } };
        expect(envelope(gitee)).toEqual(gitee);
        expect(() => envelope({ ...gitee, version: '1.47.0' })).toThrow('INVALID');
      }
      if (body.action === 'externalEvents') {
        const event = {
          ...current,
          version: '1.53.0',
          body: { action: body.action, after: 0, event: build },
        };
        expect(envelope(event)).toEqual(event);
        expect(() => envelope({ ...event, version: '1.52.0' })).toThrow('INVALID');
        for (const patch of [
          { event: build.slice(0, 12) },
          { event: build.toUpperCase() },
          { event: null },
          { after: 1 },
          { filter: {} },
        ])
          expect(() => envelope({ ...event, body: { ...event.body, ...patch } })).toThrow('INVALID');
        delete body.event;
        const read = {
          ...current,
          version: '1.48.0',
          body: { ...body, filter: { query: 'issue', category: 'community', progress: 'completed' } },
        };
        expect(envelope(read)).toEqual(read);
        expect(() => envelope({ ...read, version: '1.47.0' })).toThrow('INVALID');
        const topic = { ...read, version: '1.50.0', body: { ...body, filter: { topic: 'merged' } } };
        expect(envelope(topic)).toEqual(topic);
        expect(() => envelope({ ...topic, version: '1.49.0' })).toThrow('INVALID');
        expect(() => envelope({ ...topic, body: { ...body, filter: { topic: 'publish' } } })).toThrow(
          'INVALID',
        );
        for (const filter of [
          { query: 'x'.repeat(257) },
          { category: 'other' },
          { since: -1 },
          { secret: true },
        ])
          expect(() => envelope({ ...read, body: { ...body, filter } })).toThrow('INVALID');
        delete body.filter;
      }
      const latest = { ...current, version: body.action === 'externalTask' ? '1.51.0' : '1.44.0' };
      expect(write).toBe('key' in body);
      expect(envelope(latest)).toEqual(latest);
      expect(() =>
        envelope({ ...latest, version: body.action === 'externalTask' ? '1.50.0' : '1.43.0' }),
      ).toThrow('INVALID');
      expect(() => envelope({ ...latest, body: { ...body, extra: true } })).toThrow('INVALID');
      if (body.action === 'externalTask') {
        for (const operation of ['test', 'review', 'merge-plan'])
          expect(envelope({ ...latest, body: { ...body, operation } }).body).toMatchObject({ operation });
        for (const change of [
          { operation: 'merge' },
          { operation: 'publish' },
          { command: 'custom' },
          { url: 'https://example.invalid' },
        ])
          expect(() => envelope({ ...latest, body: { ...body, ...change } })).toThrow('INVALID');
      }
      if (body.action !== 'submit') return;
      expect(() => envelope({ ...latest, body: { ...body, externalAccess: false } })).toThrow('INVALID');
      delete body.externalAccess;
      expect(envelope({ ...latest, version: '1.43.0' }).body).toEqual(body);
    }
    if (['sessionDirectory', 'mergedHistory', 'mergeSessions', 'organizeSessions'].includes(action)) {
      if (body.action === 'organizeSessions')
        body.update = { kind: 'collapse', session: 'ok', collapsed: true };
      if (body.action === 'sessionDirectory') {
        expect(envelope({ ...current, version: '1.41.0' }).body).toEqual(body);
        expect(() => envelope({ ...current, version: '1.40.0' })).toThrow('INVALID');
        expect(() =>
          envelope({ ...current, version: '1.41.0', body: { ...body, includeActivity: false } }),
        ).toThrow('INVALID');
        delete body.includeActivity;
      }
      const latest = { ...current, version: '1.40.0' };
      expect(write).toBe('key' in body);
      expect(envelope(latest)).toEqual(latest);
      expect(() => envelope({ ...latest, version: '1.39.0' })).toThrow('INVALID');
      expect(() => envelope({ ...latest, body: { ...body, extra: true } })).toThrow('INVALID');
      return;
    }
    if (body.action === 'review') {
      expect(write).toBe(false);
      expect(envelope({ ...paged, version: '1.39.0' }).body).toEqual(body);
      expect(() => envelope({ ...paged, version: '1.38.0' })).toThrow('INVALID');
      delete body.paged;
      delete body.part;
    }
    expect(envelope(paged).body).toEqual(body);
    if (body.action === 'workerThread' || body.action === 'toolTrace') {
      expect(write).toBe(false);
      expect(() => envelope(longVersion)).toThrow('INVALID');
      const size = body.action === 'workerThread' ? 256 : 64;
      for (const offset of [size, 2 * size])
        expect(envelope({ ...paged, body: { ...body, offset } }).body).toMatchObject({ offset });
      for (const offset of [-1, 1, size + 1, 2 ** 31])
        expect(() => envelope({ ...paged, body: { ...body, offset } })).toThrow('INVALID');
      delete body.offset;
    }
    expect(envelope(longVersion).body).toEqual(body);
    if (['turnPreview', 'submit', 'feedback', 'save'].includes(body.action)) {
      const text = '🌍'.repeat(32768);
      const large = { ...body, text };
      expect(envelope({ ...longVersion, body: large }).body).toEqual(large);
      expect(() => envelope({ ...longVersion, body: { ...large, text: text + 'a' } })).toThrow('INVALID');
      expect(() => envelope({ ...longVersion, body: large, version: '1.35.0' })).toThrow('INVALID');
      if (body.action !== 'save')
        expect(() => envelope({ ...longVersion, body: { ...large, text: '' } })).toThrow('INVALID');
    }
    if (body.action === 'turnPreview' && body.binding) {
      expect(() => envelope({ ...longVersion, version: '1.35.0' })).toThrow('INVALID');
      Reflect.deleteProperty(body.binding, 'contextWindow');
    }
    expect(envelope({ ...current, version: '1.35.0' }).body).toEqual(body);
    if (body.action === 'feedback') {
      const old = { ...current, version: '1.32.0' };
      expect(envelope(current)).toEqual(current);
      expect(() => envelope(old)).toThrow('INVALID');
      const { note, workerId, additional, ...single } = body.change;
      expect(note && workerId && additional?.length).toBeTruthy();
      expect(() => envelope({ ...current, body: { ...body, change: { ...single, additional } } })).toThrow(
        'INVALID',
      );
      const extra = additional?.[0];
      for (const invalid of [
        { ...single, workerId },
        { ...single, note: '' },
        { ...single, note: 'x'.repeat(1025) },
        { ...single, note, additional: [] },
        { ...single, note, additional: [{ ...extra, base: single.base }] },
        { ...single, note, additional: Array.from({ length: 32 }, (_, i) => ({ ...extra, line: i + 1 })) },
      ])
        expect(() => envelope({ ...current, body: { ...body, change: invalid } })).toThrow('INVALID');
      body.change = single;
      expect(envelope(old)).toEqual(old);
    }
    if (action === 'layout' || action === 'setLayout') {
      expect(write).toBe(action === 'setLayout');
      expect(envelope(current)).toEqual(current);
      expect(() => envelope({ ...current, version: '1.30.0' })).toThrow('INVALID');
      if (action === 'setLayout')
        expect(() => envelope({ ...current, version: '1.33.0' })).toThrow('INVALID');
      if (action === 'setLayout')
        expect(() => envelope({ ...current, version: '1.31.0' })).toThrow('INVALID');
      return;
    }
    for (const version of ['1.30.0', '1.31.0']) expect(envelope({ ...current, version }).body).toEqual(body);
    expect(envelope(current)).toEqual(current);
    if ((body.action === 'submit' || body.action === 'feedback') && body.binding) {
      expect(() => envelope({ ...current, version: '1.29.0' })).toThrow('INVALID');
      const { contextWindow: _, ...missing } = body.binding;
      for (const binding of [
        missing,
        ...[0, 5, 1.5].map((contextPreset) => ({ ...body.binding, contextPreset })),
      ]) {
        expect(() => envelope({ ...current, body: { ...body, binding } })).toThrow('INVALID');
      }
      delete body.binding.contextPreset;
    }
    for (const version of ['1.29.0', '1.28.0']) expect(envelope({ ...current, version }).body).toEqual(body);
    const v127 = { ...current, version: '1.27.0' };
    if ((body.action === 'submit' || body.action === 'feedback') && body.binding) {
      expect(() => envelope(v127)).toThrow('INVALID');
      for (const patch of [
        { reasoning: 'automatic' },
        { contextWindow: 8191 },
        { contextWindow: 1048577 },
        { contextWindow: 55500.5 },
      ]) {
        expect(() =>
          envelope({ ...current, body: { ...body, binding: { ...body.binding, ...patch } } }),
        ).toThrow('INVALID');
      }
      delete body.binding.contextWindow;
      delete body.binding.reasoning;
    }
    expect(envelope(v127)).toEqual(v127);
    const v126 = { ...current, version: '1.26.0' };
    if (['budgetCenter', 'setBudgetPolicy', 'decideBudget'].includes(action)) {
      expect(write).toBe(action !== 'budgetCenter');
      expect(() => envelope(v126)).toThrow('INVALID');
      const patches =
        action === 'setBudgetPolicy'
          ? [
              { workers: 0 },
              { workers: 9 },
              { workers: 1.5 },
              { subagents: -1 },
              { subagents: 9 },
              { requests: 5 },
              { requests: 33 },
              { ask: 1 },
              { revision: -1 },
            ]
          : [{ workers: 8 }, { decision: 'automatic' }, { revision: 0 }];
      for (const patch of patches)
        expect(() => envelope({ ...current, body: { ...body, ...patch } })).toThrow('INVALID');
      expect(
        workbenchRequest({
          jsonrpc: '2.0',
          id: randomUUID(),
          method: 'workbench.v1',
          params: { project: 'x', trust: 1, generation: 1, body },
        }).params.body,
      ).toEqual(body);
      return;
    }
    if ('budgetPrompt' in body) {
      expect(() => envelope(v126)).toThrow('INVALID');
      delete body.budgetPrompt;
    }
    expect(envelope(v126)).toEqual(v126);
    const v125 = { ...current, version: '1.25.0' };
    if (body.action === 'moveMessage') {
      expect(write).toBe(true);
      expect(() => envelope(v125)).toThrow('INVALID');
      const order = Array.from({ length: 1024 }, (_, n) => ({ id: 'queued-' + n, revision: 1 }));
      const move = { ...current, version: '1.49.0', body: { ...body, order } };
      expect(envelope(move)).toEqual(move);
      expect(() => envelope({ ...move, version: '1.48.0' })).toThrow('INVALID');
      for (const invalid of [
        [...order, { id: 'overflow', revision: 1 }],
        [order[0], order[0]],
      ])
        expect(() => envelope({ ...move, body: { ...body, order: invalid } })).toThrow('INVALID');
      for (const patch of [
        { revision: 0 },
        { over: '' },
        { order: [] },
        { order: [{ id: body.run, revision: 0 }] },
        { order: Array(65).fill(body.order[0]) },
        { text: 'replace' },
      ])
        expect(() => envelope({ ...current, body: { ...body, ...patch } })).toThrow('INVALID');
      return;
    }
    if ('family' in body) {
      expect(() => envelope(v125)).toThrow('INVALID');
      expect(() => envelope({ ...current, body: { ...body, family: 'chat' } })).toThrow('INVALID');
      delete body.family;
    }
    expect(envelope(v125)).toEqual(v125);

    const v124 = { ...current, version: '1.24.0' };
    if (body.action === 'routeMessage') {
      expect(write).toBe(true);
      expect(() => envelope(v124)).toThrow('INVALID');
      for (const patch of [
        { revision: 0 },
        { mode: 'send' },
        { text: 'replace' },
        { target: '' },
        { workerId: randomUUID() },
      ])
        expect(() => envelope({ ...current, body: { ...body, ...patch } })).toThrow('INVALID');
      expect(
        workbenchRequest({
          jsonrpc: '2.0',
          id: randomUUID(),
          method: 'workbench.v1',
          params: { project: 'x', trust: 1, generation: 1, body },
        }).params.body,
      ).toEqual(body);
      return;
    }
    if ('followUp' in body) {
      expect(() => envelope(v124)).toThrow('INVALID');
      expect(() => envelope({ ...current, body: { ...body, followUp: 'now' } })).toThrow('INVALID');
      delete body.followUp;
    }
    expect(envelope(v124)).toEqual(v124);
    expect(envelope(current)).toEqual(current);
    const v123 = { ...current, version: '1.23.0' };
    if (action === 'developmentTeam' || action === 'retrySubagent') {
      expect(write).toBe(action === 'retrySubagent');
      expect(() => envelope(v123)).toThrow('INVALID');
      for (const patch of [
        { message: 'no' },
        { file: 'a.js' },
        { command: 'node' },
        { workerId: randomUUID() },
        { revision: 0 },
      ]) {
        expect(() => envelope({ ...current, body: { ...body, ...patch } })).toThrow('INVALID');
      }
      return;
    }
    if (body.action === 'create' || body.action === 'workerSession') {
      expect(() => envelope(v123)).toThrow('INVALID');
      if (body.action === 'create' && body.worker) delete body.worker.workerId;
      if (body.action === 'workerSession') delete body.workerId;
    }
    expect(envelope(v123)).toEqual(v123);
    expect(envelope(current)).toEqual(current);
    const earlierPage = { ...current, version: '1.22.0' };
    if (action === 'replyFile') {
      expect(write).toBe(false);
      expect(() => envelope(earlierPage)).toThrow('INVALID');
      for (const patch of [
        { part: -1 },
        { part: 32 },
        { index: 0 },
        { file: '../a' },
        { file: 'x/../a' },
        { file: '/Users/n/a' },
        { file: 'a\\b' },
        { file: 'https://x/a' },
        { key: randomUUID() },
      ])
        expect(() => envelope({ ...current, body: { ...body, ...patch } })).toThrow('INVALID');
      return;
    }
    expect(envelope(earlierPage)).toEqual(earlierPage);
    if (action === 'workerStep') {
      const extended = { ...current, version: '1.35.0', body: { ...body, ordinal: 256 } };
      expect(envelope(extended)).toEqual(extended);
      expect(envelope({ ...paged, body: { ...body, ordinal: 527 } }).body).toMatchObject({ ordinal: 527 });
      expect(() => envelope({ ...longVersion, body: { ...body, ordinal: 257 } })).toThrow('INVALID');
      expect(() => envelope({ ...extended, body: { ...body, ordinal: 257 } })).toThrow('INVALID');
      expect(write).toBe(false);
      expect(envelope(current)).toEqual(current);
      expect(() => envelope({ ...current, version: '1.21.0' })).toThrow('INVALID');
      for (const patch of [
        { ordinal: 0 },
        { ordinal: 33 },
        { file: 'any.js' },
        { command: 'node' },
        { key: randomUUID() },
      ])
        expect(() => envelope({ ...current, body: { ...body, ...patch } })).toThrow('INVALID');
      return;
    }
    expect(envelope({ ...current, version: '1.21.0' })).toEqual({ ...current, version: '1.21.0' });
    expect(envelope(current)).toEqual(current);
    if ('saveToProject' in body) {
      expect(() => envelope({ ...current, version: '1.20.0' })).toThrow('INVALID');
      delete body.saveToProject;
    }
    const e = { ...command(body), version: '1.20.0' };
    const v119 = { ...e, version: '1.19.0' };
    if (action === 'workerSession' || action === 'create') expect(() => envelope(v119)).toThrow('INVALID');
    else expect(envelope(v119)).toEqual(v119);
    const old = structuredClone(body);
    if (old.action === 'create') delete old.worker;
    const earlier = { ...e, body: old, version: '1.18.0' };
    const preview = action === 'turnPreview' || action === 'workerSession';
    if (preview) expect(() => envelope(earlier)).toThrow('INVALID');
    else expect(envelope(earlier)).toEqual(earlier);
    const v117 = { ...e, body: old, version: '1.17.0' };
    const preference = action === 'setPreferences' && 'permission' in body;
    const sessionPermission = action === 'setSessionPermission';
    const previousBody = structuredClone(old);
    if (previousBody.action === 'setPreferences')
      delete (previousBody as { permission?: 'ask' | 'assist' | 'full' }).permission;
    if ('automatic' in previousBody) delete previousBody.automatic;
    if (previousBody.action === 'modelConnections') delete previousBody.includePermission;
    if ((previousBody.action === 'submit' || previousBody.action === 'feedback') && previousBody.binding)
      delete previousBody.binding.initialPermission;
    if (preference || preview) expect(() => envelope(v117)).toThrow('INVALID');
    const previousVersion = { ...v117, body: previousBody };
    if (!preference && !preview) expect(envelope(previousVersion)).toEqual(previousVersion);
    const after116 = sessionPermission || preview;
    const v116 = { ...previousVersion, version: '1.16.0' };
    if (after116) expect(() => envelope(v116)).toThrow('INVALID');
    else expect(envelope(v116)).toEqual(v116);
    const after115 = after116 || action === 'pinSession' || action === 'renameSession';
    const v115 = { ...previousVersion, version: '1.15.0' };
    if (after115 || action === 'snapshot') expect(() => envelope(v115)).toThrow('INVALID');
    else expect(envelope(v115)).toEqual(v115);
    const after114 = action === 'workerThread' || after115 || action === 'snapshot';
    const v114 = { ...previousVersion, version: '1.14.0' };
    if (after114) expect(() => envelope(v114)).toThrow('INVALID');
    else expect(envelope(v114)).toEqual(v114);
    const v113 = { ...previousVersion, version: '1.13.0' };
    if (after114) expect(() => envelope(v113)).toThrow('INVALID');
    else expect(envelope(v113)).toEqual(v113);
    if (body.action === 'submit' || body.action === 'feedback' || body.action === 'setPreferences') {
      const direct = { ...body, mode: 'work' };
      expect(envelope({ ...e, body: direct }).body).toEqual(direct);
      expect(() => envelope({ ...v113, body: { ...previousBody, mode: 'work' } })).toThrow('INVALID');
      expect(() => envelope({ ...e, body: { ...direct, mode: 'shell' } })).toThrow('INVALID');
    }
    const setup = [
      'buildOptions',
      'personalProfile',
      'setPersonalProfile',
      'prepareBuild',
      'buildDefaults',
      'configureBuild',
      'chooseEngine',
      'preferences',
      'setPreferences',
      'setBudget',
    ].includes(action);
    const personal = action === 'personalProfile' || action === 'setPersonalProfile';
    const v112 = { ...previousVersion, version: '1.12.0' };
    if (personal || after114) expect(() => envelope(v112)).toThrow('INVALID');
    else expect(envelope(v112)).toEqual(v112);
    const v111 = { ...previousVersion, version: '1.11.0' };
    if (after114 || personal || action === 'prepareBuild' || action === 'buildDefaults')
      expect(() => envelope(v111)).toThrow('INVALID');
    else expect(envelope(v111)).toEqual(v111);
    const v110 = { ...previousVersion, version: '1.10.0' };
    if (after114 || setup) expect(() => envelope(v110)).toThrow('INVALID');
    else expect(envelope(v110)).toEqual(v110);
    const v19 = { ...previousVersion, version: '1.9.0' };
    if (after114 || setup || action === 'turnPoint') expect(() => envelope(v19)).toThrow('INVALID');
    else expect(envelope(v19)).toEqual(v19);
    const modern =
      after114 ||
      setup ||
      [
        'turnPoint',
        'modelConnections',
        'modelCatalogue',
        'modelDiscover',
        'modelConfigure',
        'modelDefault',
      ].includes(action);
    const legacyBody = { ...previousBody };
    if ('binding' in legacyBody) delete legacyBody.binding;
    const v18 = { ...previousVersion, version: '1.8.0' };
    if (modern || 'binding' in body) expect(() => envelope(v18)).toThrow('INVALID');
    const previous = { ...v18, body: legacyBody };
    if (!modern) expect(envelope(previous)).toEqual(previous);
    const board = modern || ['overview', 'activity', 'execution', 'tasks'].includes(action);
    const v17 = { ...previous, version: '1.7.0' };
    if (board) expect(() => envelope(v17)).toThrow('INVALID');
    else expect(envelope(v17)).toEqual(v17);
    const native = action === 'chooseEngine' || action === 'addLocalProject' || action === 'showDirectory';
    const v16 = { ...previous, version: '1.6.0' };
    if (native || board) expect(() => envelope(v16)).toThrow('INVALID');
    else expect(envelope(v16)).toEqual(v16);
    const guarded = board || native || action === 'clearPreview' || action === 'clearSession';
    const v15 = { ...previous, version: '1.5.0' };
    if (guarded) expect(() => envelope(v15)).toThrow('INVALID');
    else expect(envelope(v15)).toEqual(v15);
    const v14 = { ...previous, version: '1.4.0' };
    const observation = guarded || action === 'readiness' || action === 'toolTrace';
    if (observation) expect(() => envelope(v14)).toThrow('INVALID');
    else expect(envelope(v14)).toEqual(v14);
    const v13 = { ...previous, version: '1.3.0' };
    const latestOnly = observation || action === 'branchHistory';
    if (latestOnly) expect(() => envelope(v13)).toThrow('INVALID');
    else expect(envelope(v13)).toEqual(v13);
    const v12 = { ...previous, version: '1.2.0' };
    if (latestOnly || action === 'chooseProject') expect(() => envelope(v12)).toThrow('INVALID');
    else expect(envelope(v12)).toEqual(v12);
    const prior = { ...previous, version: '1.1.0' };
    if (latestOnly || action === 'modelScope' || action === 'chooseProject')
      expect(() => envelope(prior)).toThrow('INVALID');
    else expect(envelope(prior)).toEqual(prior);
    const legacy = command(legacyBody);
    if (
      latestOnly ||
      action === 'find' ||
      action === 'feedback' ||
      action === 'modelScope' ||
      action === 'chooseProject'
    )
      expect(() => envelope(legacy)).toThrow();
    else expect(envelope(legacy)).toEqual(legacy);
    expect(envelope(e)).toEqual(e);
    expect('key' in body).toBe(write);
    for (const invalid of [
      { ...e, version: '2' },
      { ...e, signature: build },
      { ...e, body: { ...body, root: '/tmp' } },
      { ...e, body: { ...body, action: 'daemon.stop' } },
    ])
      expect(() => envelope(invalid)).toThrow('INVALID');
    const local = {
      jsonrpc: '2.0',
      id: randomUUID(),
      method: 'workbench.v1',
      params: { generation: 1, trust: 1, project: 'p', body },
    };
    if (native || ['pair', 'hello', 'lock', 'claim', 'projects', 'chooseProject'].includes(action))
      expect(() => workbenchRequest(local)).toThrow();
    else expect(workbenchRequest(local)).toEqual(local);
  },
);
test('WB06 pin ordering is opt-in and the original snapshot remains a valid read', () => {
  const body = { action: 'snapshot', after: 0, watermark: 0 };
  for (const version of ['1.0.0', '1.15.0', '1.16.0']) {
    const read = { ...command(body), version };
    expect(envelope(read).body).toEqual(body);
    expect(() => envelope({ ...read, body: { ...body, pinFirst: 'true' } })).toThrow('INVALID');
  }
});
test('WB04 profile accepts only a fixed raster thumbnail or an empty photo', () => {
  const profile = { revision: 0, nickname: 'OmniCode', avatar: 'violet', photo: 'x'.repeat(49152) };
  const save = (value: object) =>
    envelope({
      ...command({ action: 'setPersonalProfile', key: randomUUID(), ...value }),
      version: '1.13.0',
    });
  expect(personalProfile(profile)).toEqual(profile);
  expect(save(profile).body).toMatchObject(profile);
  for (const fields of [
    { photo: 'https://example.test/avatar.png' },
    { photo: 'data:image/png;base64,aaaa' },
    { photo: profile.photo.slice(1) },
    { photo: profile.photo + 'x' },
    { photo: profile.photo.slice(1) + '=' },
    { file: 'original.jpg' },
    { nickname: 'x'.repeat(33) },
    { nickname: 'a\nb' },
  ]) {
    const invalid = { ...profile, ...fields };
    expect(() => personalProfile(invalid)).toThrow('INVALID');
    expect(() => save(invalid)).toThrow('INVALID');
  }
});

test('WB08 guarded clear is a new write with closed fields and no legacy fallback', () => {
  const version = '1.6.0';
  const base = { session: 'sample', revision: 1, watermark: 2 };
  const body = { action: 'clearSession', ...base, digest: build, key: randomUUID() };
  const wrap = (body: unknown) => ({ ...command(body), version });
  expect(envelope(wrap(body)).body).toEqual(body);
  for (const invalid of [
    { digest: undefined },
    { digest: 'short' },
    { watermark: -1 },
    { key: undefined },
    { text: 'private' },
  ])
    expect(() => envelope(wrap({ ...body, ...invalid }))).toThrow('INVALID');
  const preview = { action: 'clearPreview', ...base };
  expect(envelope(wrap(preview)).body).toEqual(preview);
  expect(() => envelope(wrap({ ...preview, key: body.key }))).toThrow('INVALID');
  const view = {
    ...base,
    project: 'scope',
    trust: 1,
    draftRevision: 2,
    hasDraft: true,
    intervention: false,
    digest: build,
  };
  expect(clearPreview(view)).toEqual(view);
  for (const invalid of [
    { text: 'private' },
    { digest: undefined },
    { draftRevision: -1 },
    { trust: 0 },
    { intervention: 0 },
  ])
    expect(() => clearPreview({ ...view, ...invalid })).toThrow('INVALID');
});
test('ambiguous JSON and arbitrary error details never enter the protocol', () => {
  const e = command({ action: 'claim' });
  expect(() => decode(Buffer.from(JSON.stringify(e).replace('{', '{"version":"1.0.0",')))).toThrow();
  expect(() => decode(Buffer.from([0xff]))).toThrow();
  expect(() =>
    reply({ ok: false, request: e.request, error: 'DENIED', accepted: 'no', stack: 'private-path' }),
  ).toThrow();
  expect(() =>
    envelope(
      command({
        action: 'submit',
        session: 'p',
        revision: 1,
        key: randomUUID(),
        mode: 'ask',
        text: 'x'.repeat(8001),
      }),
    ),
  ).toThrow();
});

function device() {
  let time = 100,
    code = '';
  const host = pairing(
    build,
    () => time,
    (c) => {
      code = c;
    },
  );
  const connection = randomUUID();
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const data = publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('hex');
  function packet(body: WebCommand, values: Partial<Envelope> = {}, signer = privateKey) {
    const e = envelope({ ...command(body), instance: host.instance, connection, ...values });
    const raw = Buffer.from(JSON.stringify(e));
    const signature = sign('sha256', Buffer.concat([Buffer.from(origin + '\nPOST\n/workbench/v1\n'), raw]), {
      key: signer,
      dsaEncoding: 'ieee-p1363',
    }).toString('hex');
    return (address = origin) => host.accept(e, address, body.action === 'pair' ? undefined : signature, raw);
  }
  packet({ action: 'pair', publicKey: data })();
  const scope = { project: 'project', trust: 1 };
  const bind = () => {
    host.allow(code, 'read', [{ id: 'project', name: 'example', trust: 1 }]);
    packet({ action: 'claim' })();
    const open = packet({ action: 'open' }, scope)();
    if (!('finish' in open)) throw Error();
    open.finish({ generation: 5 });
  };
  return {
    host,
    connection,
    code,
    packet,
    scope,
    bind,
    advance: (ms: number) => {
      time += ms;
    },
  };
}
test('signed requests bind origin, version, project, host generation, nonce and mode', () => {
  const { packet, scope, bind, host, connection } = device();
  expect(() => packet({ action: 'open' }, scope)()).toThrow('LOCKED');
  bind();
  const request = packet({ action: 'usage' }, { ...scope, generation: 5 });
  expect(() => request(origin + '1')).toThrow('DENIED');
  const pending = request();
  expect(() => request()).toThrow('DENIED');
  expect(() => packet({ action: 'scan', key: randomUUID() }, { ...scope, generation: 5 })()).toThrow(
    'DENIED',
  );
  expect(() => packet({ action: 'usage' }, { ...scope, generation: 6 })()).toThrow('CONFLICT');
  expect(() => packet({ action: 'usage' }, { ...scope, project: 'other', generation: 5 })()).toThrow(
    'DENIED',
  );
  expect(() => packet({ action: 'usage' }, { ...scope, trust: 2, generation: 5 })()).toThrow('DENIED');
  expect(() => packet({ action: 'projects' }, { build: 'b'.repeat(64) })()).toThrow('VERSION');
  host.revoke(connection);
  if (!('finish' in pending)) throw Error();
  const finish = pending.finish;
  if (!finish) throw Error();
  expect(() => finish({})).toThrow('LOCKED');
});
test('WF08 a different page cannot claim an approved connection, even with its code and id', () => {
  const { host, packet, code, connection } = device();
  const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const next = randomUUID();
  const publicKey = other.publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('hex');
  packet({ action: 'pair', publicKey }, { connection: next })();
  host.allow(code, 'work', [{ id: 'project', name: 'synthetic', trust: 1 }]);
  expect(() => packet({ action: 'claim' }, { connection }, other.privateKey)()).toThrow('DENIED');
  expect(packet({ action: 'claim' }, { connection: next }, other.privateKey)()).toEqual({
    response: { waiting: true },
  });
  expect(() => packet({ action: 'projects' }, { connection: next }, other.privateKey)()).toThrow('LOCKED');
  expect(packet({ action: 'claim' })()).toMatchObject({ response: { waiting: false, mode: 'work' } });
  expect(() => packet({ action: 'claim' })()).toThrow('DENIED');
  expect(
    host
      .list()
      .filter((r) => r.claimed)
      .map((r) => r.id),
  ).toEqual([connection]);
});

test('pairing expires, background traffic cannot renew, activity has an absolute limit', () => {
  const a = device();
  a.advance(90000);
  expect(a.bind).toThrow();
  const b = device();
  b.bind();
  b.advance(1799999);
  b.packet({ action: 'projects' })();
  b.advance(1);
  expect(() => b.packet({ action: 'projects' })()).toThrow('LOCKED');
  const c = device();
  c.bind();
  for (let k = 1; k < 32; k++) {
    c.advance(900000);
    c.packet({ action: 'projects' }, { activity: true })();
  }
  c.advance(900000);
  expect(() => c.packet({ action: 'projects' })()).toThrow('LOCKED');
});

test('a clock rollback invalidates existing page approvals', () => {
  const a = device();
  a.bind();
  a.advance(5000);
  a.packet({ action: 'projects' })();
  a.advance(-1000);
  expect(() => a.packet({ action: 'projects' })()).toThrow('LOCKED');
});

test('WB11 limits the response to origins and known metering fields', () => {
  const valid = {
    model: {
      model: 'local',
      provider: 'local',
      origin: 'http://127.0.0.1:1234',
      revision: 1,
      tokens: 50000,
      cost: 4000,
      rate: 1,
    },
    usage: { requests: 1, tokens: 0, reserved: 0, unknown: 2048, cost: 12 },
    approval: null,
  };
  expect(modelScope(valid)).toEqual(valid);
  for (const value of [
    { ...valid, model: { ...valid.model, origin: 'http://127.0.0.1:1234/private' } },
    { ...valid, model: { ...valid.model, origin: 'https://example.org' } },
    { ...valid, model: { ...valid.model, credentials: 'no' } },
    { ...valid, usage: { ...valid.usage, unknown: -1 } },
    { ...valid, usage: { ...valid.usage, project: 'id' } },
    { ...valid, approval: { id: 'a', prompt: 'hidden' } },
  ])
    expect(() => modelScope(value)).toThrow('INVALID');
});

test('a signed lock can abandon an unclaimed challenge, including the gap after terminal approval', () => {
  const a = device();
  expect(() => a.packet({ action: 'lock' })()).toThrow('LOCKED');
  const abandon = a.packet({ action: 'lock' }, { version: '1.2.0' });
  expect(() => abandon(origin + '2')).toThrow('DENIED');
  expect(a.host.list()).toHaveLength(1);
  expect(abandon()).toMatchObject({ response: { locked: true } });
  expect(a.host.list()).toHaveLength(0);
  expect(a.bind).toThrow();
  expect(() => abandon()).toThrow('LOCKED');
  const b = device();
  const first = b.host.list()[0];
  if (!first) throw Error();
  b.host.allow(first.code, 'read', [{ id: 'project', name: 'example', trust: 1 }]);
  b.packet({ action: 'lock' }, { version: '1.2.0' })();
  expect(() => b.packet({ action: 'claim' })()).toThrow('LOCKED');
  expect(b.host.list()).toHaveLength(0);
});

test('page unload fences late replies and repeated release, leaving no active grant', () => {
  const d = device();
  d.bind();
  const pending = d.packet({ action: 'usage' }, { ...d.scope, generation: 5 })();
  if (!('finish' in pending) || !pending.finish) throw Error();
  const finish = pending.finish;
  const leave = d.packet({ action: 'lock' });
  leave();
  expect(d.host.list()).toHaveLength(0);
  expect(() => finish({})).toThrow('LOCKED');
  expect(() => leave()).toThrow('LOCKED');
});

test('a directory hint needs a signed open page, has no IPC route and grants no additional project', () => {
  const a = device();
  const version = '1.3.0' as const;
  const body = { action: 'chooseProject' } as const;
  const context = { ...a.scope, generation: 5, version };
  expect(() => a.packet(body, context)()).toThrow('LOCKED');
  a.bind();
  expect(() => a.packet(body, { ...context, generation: 4 })()).toThrow('CONFLICT');
  expect(() => a.packet(body, { ...context, project: 'other' })()).toThrow('DENIED');
  const request = a.packet(body, context);
  const result = request();
  expect(result).toMatchObject({ selection: true });
  expect(result).not.toHaveProperty('params');
  expect(request).toThrow('DENIED');
  expect(a.packet({ action: 'projects' }, { version })()).toMatchObject({
    response: { projects: [{ id: 'project' }] },
  });
  a.host.forget('other');
  expect(a.host.list()).toHaveLength(1);
  a.host.forget('project');
  expect(() => a.packet(body, context)()).toThrow('LOCKED');
});

test('WB12 accepts an optional next batch ID only on a team member', () => {
  const member = { workerId: randomUUID(), module: 'chart', files: ['chart/index.js'], history: [] };
  const team = {
    project: 'project',
    generation: 3,
    trust: 2,
    session: 'session',
    run: 'first',
    cursor: 42,
    members: [member],
    steps: [],
  };
  expect(developmentTeam(team)).toEqual(team);
  const next = (continuedIn: unknown) => ({ ...team, members: [{ ...member, continuedIn }] });
  expect(developmentTeam(next('second'))).toEqual(next('second'));
  for (const id of [null, {}, '', '../run', 'x'.repeat(97)])
    expect(() => developmentTeam(next(id))).toThrow('INVALID');
  expect(() => developmentTeam({ ...team, continuedIn: 'second' })).toThrow('INVALID');
  expect(() =>
    envelope({
      ...command({ action: 'developmentTeam', run: team.run, session: team.session, continuedIn: 'second' }),
      version: '1.52.0',
    }),
  ).toThrow('INVALID');
});

test('WB08 history projections reject hidden metadata and allow identical exchanges', () => {
  const exchange = { input: 'same', answer: 'same' };
  const page = { cursor: 5, total: 2, next: null, items: [exchange, exchange] };
  expect(branchPage(page)).toEqual(page);
  expect(() => branchPage({ ...page, items: [{ ...exchange, root: 'local' }] })).toThrow('INVALID');
  expect(() => branchPage({ ...page, total: 13 })).toThrow('INVALID');
  const head = {
    current: { id: 'a', project: 'p', state: 'open', title: 'A', created: 1, revision: 1 },
    total: 0,
    next: null,
    cursor: 5,
    items: [],
    branch: [exchange],
  };
  expect(threadPage(head)).toEqual(head);
  const origin = { id: build, kind: 'github', name: 'Project', preview: 'Issue opened' };
  const linked = (externalEvent: unknown) => ({
    ...head,
    total: 1,
    items: [
      {
        ...exchange,
        id: 'msg',
        session: 'a',
        revision: 1,
        created: 1,
        mode: 'ask',
        state: 'completed',
        review: false,
        terminal: false,
        externalEvent,
      },
    ],
  });
  expect(threadPage53(linked(origin))).toEqual(linked(origin));
  expect(() => threadPage49(linked(origin))).toThrow('INVALID');
  for (const patch of [{ id: '1234' }, { kind: 'x/y' }, { secret: 'private' }, { preview: 'x'.repeat(142) }])
    expect(() => threadPage53(linked({ ...origin, ...patch }))).toThrow('INVALID');
  const queue = Array.from({ length: 1024 }, (_, i) => ({
    id: 'queued-' + i,
    target: 'running',
    revision: 1,
    text: 'msg',
    mode: 'queue',
    canSteer: false,
    byMain: false,
  }));
  expect(threadPage49({ ...head, queue }).queue).toHaveLength(1024);
  expect(() => threadPage36({ ...head, queue: queue.slice(0, 65) })).toThrow('INVALID');
  expect(() => threadPage49({ ...head, queue: [...queue, { ...queue[0], id: 'overflow' }] })).toThrow(
    'INVALID',
  );
  expect(() => threadPage49({ ...head, queue: [{ ...queue[0], truncated: false }] })).toThrow('INVALID');
  expect(() => threadPage({ ...head, current: { ...head.current, token: 'no' } })).toThrow('INVALID');
  expect(() => threadPage({ ...head, branch: [{ ...exchange, grant: 'no' }] })).toThrow('INVALID');
});

test('WB15 reply file responses have a closed metadata and raster projection', () => {
  const base = {
    project: 'project',
    trust: 1,
    generation: 2,
    index: 1,
    file: 'docs/page.png',
    digest: build,
    size: 3,
    part: 0,
  };
  const image = { type: 'image/png', data: 'YWJj' };
  const row = { ...base, image };
  expect(replyFile(row)).toEqual(row);
  expect(replyFile({ ...base, file: 'index.html', image: null }).image).toBeNull();
  for (const patch of [
    { image: { ...image, type: 'image/svg+xml' } },
    { image: { ...image, data: 'data:image/png,abc' } },
    { image: { ...image, data: 'a'.repeat(174765) } },
    { image: { ...image, path: '/tmp/demo' } },
    { part: 32 },
    { file: '/tmp/page.png' },
    { index: 0 },
    { content: 'unbounded' },
  ])
    expect(() => replyFile({ ...row, ...patch })).toThrow('INVALID');
});

test('WB12 Worker conversations exclude provider messages, raw calls, output and execution grants', () => {
  const assignment = { objective: 'Check', criteria: '', at: 10 };
  const developer = { assignment, report: { summary: 'Done', at: 14 } };
  const read = { name: 'read', at: 12, file: 'index.html' };
  const thread = {
    project: randomUUID(),
    session: randomUUID(),
    run: randomUUID(),
    trust: 1,
    generation: 2,
    cursor: 4,
    created: 9,
    state: 'completed',
    mode: 'build',
    input: 'Read',
    developer,
    reviewer: null,
    calls: [read],
    operations: [],
    files: [],
  };
  expect(workerThread(thread)).toEqual(thread);
  const step = {
    ...read,
    project: thread.project,
    session: thread.session,
    run: thread.run,
    trust: thread.trust,
    generation: thread.generation,
    cursor: thread.cursor,
    ordinal: 1,
    status: 'returned',
    source: '',
    patch: null,
    created: false,
    aggregate: false,
    command: null,
    exit: null,
  };
  expect(workerStep(step)).toEqual(step);
  expect(workerStep37({ ...step, ordinal: 527 }).ordinal).toBe(527);
  expect(() => workerStep({ ...step, ordinal: 527 })).toThrow('INVALID');
  const page = { offset: 512, calls: 513, operations: 255 };
  expect(workerThread37({ ...thread, page }).calls).toEqual([read]);
  for (const shell of ['bash', 'powershell']) {
    const call = { name: 'other', at: 11, file: null, shell };
    const latest = { ...thread, page, calls: [call] };
    expect(workerThread46(latest)).toEqual(latest);
    expect(() => workerThread37(latest)).toThrow('INVALID');
    expect(() => workerThread46({ ...thread, calls: [{ ...read, shell }] })).toThrow('INVALID');
    for (const patch of [{ shell: 'cmd.exe' }, { stdin: 'private' }, { command: 'private' }, { exit: 0 }])
      expect(() => workerThread46({ ...thread, calls: [{ ...call, ...patch }] })).toThrow('INVALID');
  }
  for (const patch of [{ offset: 513 }, { offset: 511 }, { calls: 514 }, { operations: 513 }])
    expect(() => workerThread37({ ...thread, page: { ...page, ...patch } })).toThrow('INVALID');
  expect(() => workerThread({ ...thread, page })).toThrow('INVALID');
  expect(workerStep({ ...step, ordinal: 256, source: '界'.repeat(65536) }).ordinal).toBe(256);
  expect(workerThread({ ...thread, calls: Array(256).fill(read) }).calls).toHaveLength(256);
  for (const invalid of [
    { arguments: 'private' },
    { output: 'private' },
    { source: 'x'.repeat(65537) },
    { patch: 'x'.repeat(65537) },
    { command: 'x'.repeat(3073) },
    { exit: 256 },
    { ordinal: 0 },
  ])
    expect(() => workerStep({ ...step, ...invalid })).toThrow('INVALID');
  for (const patch of [
    { grant: true },
    { developer: { ...developer, system: 'hidden' } },
    { reviewer: { ...developer, report: { summary: 'done', at: 1, reasoning: 'hidden' } } },
    { calls: [{ ...read, arguments: 'unsafe' }] },
    { calls: Array(257).fill(read) },
    { operations: [{ name: 'test', test: 'passed', output: 'unsafe' }] },
    { mode: 'plan' },
  ])
    expect(() => workerThread({ ...thread, ...patch })).toThrow('INVALID');
});
test('WB19 accepts only bounded declarations and correlated receipt markers', () => {
  const scope = { skill: true, mcp: 'stdio', language: true };
  const declaration = {
    ...scope,
    state: 'declared',
    expires: 44000,
    suite: 'fixed',
    model: 'matched',
    files: 2,
    writable: 1,
  };
  expect(readiness(declaration)).toEqual(declaration);
  for (const bad of [
    { ...declaration, writable: 3 },
    { ...declaration, state: 'expired' },
    { ...declaration, port: 4000 },
    { state: 'invalid', skill: true },
  ])
    expect(() => readiness(bad)).toThrow('INVALID');
  const trace = {
    run: randomUUID(),
    approval: 'approved',
    scope,
    operations: [{ ordinal: 1, result: true, stop: true }],
    terminal: { service: 'stopped', verified: true, expires: 44000, generation: 1, output: 'digest-only' },
  };
  expect(toolTrace(trace)).toEqual(trace);
  const last = {
    ...trace,
    page: { offset: 64, total: 65 },
    operations: [{ ordinal: 65, result: true, stop: true }],
  };
  expect(toolTrace37(last)).toEqual(last);
  expect(() => toolTrace(last)).toThrow('INVALID');
  expect(() => toolTrace37({ ...last, operations: trace.operations })).toThrow('INVALID');
  expect(() => toolTrace37({ ...last, page: { offset: 64, total: 66 } })).toThrow('INVALID');
  for (const patch of [
    { approval: 'pending' },
    { approval: 'unavailable' },
    { scope: null },
    { operations: [] },
    { operations: [{ ordinal: 2, result: true, stop: true }] },
    { operations: [{ ordinal: 1, result: true, stop: false }] },
    { terminal: { ...trace.terminal, verified: false } },
    { terminal: { ...trace.terminal, output: 'stdout' } },
    { scope: { ...scope, url: 'https://invalid' } },
  ])
    expect(() => toolTrace({ ...trace, ...patch })).toThrow('INVALID');
});

test('WB 1.39 binds large scopes to observed indices and preserves 1.38 and 1.37 limits', () => {
  const files = Array.from({ length: 1024 }, (_, i) => i);
  const body = {
    action: 'configureBuild',
    key: randomUUID(),
    stamp: build,
    files,
    writable: files,
    check: 0,
    duration: 'day',
  };
  const message = { ...command(body), version: '1.38.0' };
  expect(envelope(message).body).toEqual(body);
  expect(() => envelope({ ...message, version: '1.37.0' })).toThrow();
  const larger = Array.from({ length: 16384 }, (_, i) => i);
  const request = { ...message, version: '1.39.0', body: { ...body, files: larger, writable: larger } };
  expect(envelope(request).body).toEqual(request.body);
  expect(() => envelope({ ...request, version: '1.38.0' })).toThrow();
  expect(() => envelope({ ...request, body: { ...request.body, files: [...larger, 16384] } })).toThrow();
  for (const items of [[...files, 1024], [...files.slice(1), 1], ['index.js']])
    expect(() => envelope({ ...message, body: { ...body, files: items } })).toThrow();
});

test('WB 1.39 binds each patch page to its run, index and digest', () => {
  const body = {
    action: 'review',
    run: randomUUID(),
    paged: true,
    part: { change: 0, page: 1, digest: build },
  };
  const request = { ...command(body), version: '1.39.0' };
  expect(envelope(request).body).toEqual(body);
  expect(() => envelope({ ...request, version: '1.38.0' })).toThrow();
  for (const part of [{ page: -1 }, { change: -2 }, { digest: 'bad' }, { file: '/tmp' }])
    expect(() => envelope({ ...request, body: { ...body, part: { ...body.part, ...part } } })).toThrow();
});

test('WB08 only includes running flags on request and requires them for every requested row', () => {
  const session = {
    id: 's',
    project: 'p',
    revision: 1,
    created: 1,
    title: 'Main',
    state: 'open',
    family: 'super',
    pinned: false,
    collapsed: false,
    merged: false,
  };
  const worker = {
    id: build,
    session: 's',
    run: 'r',
    role: 'developer',
    title: 'Worker',
    group: 's',
    linked: null,
    recycled: false,
    lifetime: 'long',
  };
  const legacy = {
    project: 'p',
    trust: 1,
    generation: 1,
    cursor: 3,
    total: 2,
    next: null,
    revision: 0,
    sessions: [session],
    workers: [worker],
  };
  const active = {
    ...legacy,
    sessions: [{ ...session, running: true }],
    workers: [{ ...worker, running: false }],
  };
  expect(sessionDirectory(legacy)).toEqual(legacy);
  expect(sessionDirectory(active, true)).toEqual(active);
  expect(() => sessionDirectory(active)).toThrow('INVALID');
  expect(() => sessionDirectory(legacy, true)).toThrow('INVALID');
  expect(() => sessionDirectory({ ...active, workers: [worker] }, true)).toThrow('INVALID');
  expect(() => sessionDirectory({ ...active, sessions: [session] }, true)).toThrow('INVALID');
});
