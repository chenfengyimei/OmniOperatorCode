type Shape = Record<string, unknown>;
const text = (maxLength: number, minLength = 1) => ({ type: 'string', minLength, maxLength });
const list = (items: unknown, maxItems = 64, minItems = 0) => ({
  type: 'array',
  items,
  maxItems,
  minItems,
  uniqueItems: true,
});
const choice = (...values: string[]) => ({ type: 'string', enum: values });
const num = (minimum = 0, maximum = 2147483647) => ({ type: 'integer', minimum, maximum });
const record = (properties: Shape, optional: string[] = []) => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter((k) => !optional.includes(k)),
  additionalProperties: false,
});
const id = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$' };
const digest = { type: 'string', pattern: '^[0-9a-f]{64}$' };
const uuid = {
  type: 'string',
  pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
};
const version = { type: 'string', pattern: '^[0-9]{1,6}\\.[0-9]{1,6}\\.[0-9]{1,6}$' };
const nat = num(),
  pos = num(1),
  revision = pos,
  session = id,
  run = id,
  after = nat,
  until = num(1, Number.MAX_SAFE_INTEGER);
const yes = { type: 'boolean' };
const strings = list(text(512)),
  ids = list(id),
  many = list(id, 64, 1);
const file = text(512),
  index = pos;
const anchor = record({ file, digest, index, line: pos, end: pos });
const agreement = record({
  id,
  version,
  participants: many,
  sources: ids,
  provider: strings,
  consumer: strings,
  shared: strings,
  input: text(4096),
  output: text(4096),
  events: strings,
  lifecycle: strings,
  checks: ids,
  migration: text(512, 0),
  declaration: digest,
});
const team = { id, members: many, contracts: ids, milestones: many, order: many, checks: ids, revision };
const readiness = choice('proposed', 'specified', 'mock-ready', 'implemented', 'verified', 'accepted');
export const catalogue: {
  protocol: string;
  action: string;
  write: boolean;
  schema: ReturnType<typeof record>;
}[] = [];
function add(n: number, action: string, properties: Shape = {}, write = false, optional: string[] = []) {
  catalogue.push({
    protocol: 'WB' + String(n).padStart(2, '0'),
    action,
    write,
    schema: record({ action: { const: action }, ...(write ? { key: uuid } : {}), ...properties }, optional),
  });
}
add(1, 'hello');
add(2, 'pair', { publicKey: { type: 'string', pattern: '^04[0-9a-f]{128}$' } });
add(2, 'claim');
add(3, 'projects');
add(3, 'lock');
add(4, 'open');
add(5, 'lookup', { intent: uuid });
add(5, 'recent', { after });
add(6, 'snapshot', { after, watermark: nat });
add(7, 'events', { after, session }, false, ['session']);
add(8, 'create', { title: text(120), parent: id }, true, ['parent']);
add(8, 'change', { session, revision, state: choice('archive', 'resume', 'clear') }, true);
add(8, 'thread', { session, after, watermark: nat });
add(8, 'draft', { session });
add(8, 'save', { session, revision: nat, text: text(4096, 0) }, true);
add(
  9,
  'submit',
  { session, revision, mode: choice('ask', 'plan', 'build'), text: text(8000), anchor },
  true,
  ['anchor'],
);
add(9, 'control', { run, revision, command: choice('pause', 'resume', 'cancel') }, true);
add(10, 'inbox', { after, watermark: nat });
add(10, 'decide', { approval: id, revision, digest, decision: choice('approve', 'reject') }, true);
add(11, 'usage');
add(12, 'organization', { after });
add(13, 'ar.pending', { session });
add(
  13,
  'ar.intervene',
  {
    session,
    kinds: list(
      choice('assist', 'takeover', 'integration', 'review', 'arbitration', 'recovery', 'human', 'domain'),
      8,
    ),
    subject: id,
    relation: id,
    revision,
  },
  true,
  ['subject', 'relation', 'revision'],
);
const ar = (action: string, params: Shape = {}, write = false, optional: string[] = []) =>
  add(14, 'ar.' + action, params, write, optional);
ar('templates');
ar('list', { offset: nat });
ar(
  'subject',
  {
    id,
    kind: choice(
      'workstream',
      'module',
      'role',
      'domain',
      'group',
      'workflow',
      'task',
      'assignment',
      'session',
    ),
  },
  true,
);
ar(
  'propose',
  {
    source: id,
    target: id,
    types: list(
      choice(
        'contract',
        'dependency',
        'synchronization',
        'integration',
        'review',
        'collaboration',
        'delegation',
        'capability',
      ),
      8,
      1,
    ),
    direction: choice('forward', 'both'),
    topics: ids,
    contracts: ids,
    obligations: strings,
    until,
  },
  true,
);
for (const a of ['activate', 'suspend', 'resume', 'close']) ar(a, { id, revision }, true);
for (const a of ['relationship', 'history', 'membership']) ar(a, { id });
ar('graph', { subject: id, depth: num(1, 8), offset: nat });
ar('changes');
ar('contract', { id, version }, false, ['version']);
ar('change', { agreement, until }, true);
ar('validate', { agreement });
ar('impact', { agreement });
ar(
  'vote',
  { change: id, subject: id, fingerprint: digest, decision: choice('agree', 'reject'), reason: text(512) },
  true,
);
for (const a of ['approve', 'publish']) ar(a, { id, fingerprint: digest }, true);
ar(
  'dependency',
  {
    relationship: id,
    provider: id,
    consumer: id,
    object: id,
    version,
    readiness,
    required: readiness,
    mode: choice('hard', 'soft', 'stage', 'alternative'),
    alternatives: ids,
  },
  true,
);
ar('dependencies', { subject: id, final: yes });
ar('sync', { relationship: id, topic: id, recipient: id, reference: id, deadline: until }, true);
ar('ack', { id }, true);
ar(
  'obligation',
  {
    relationship: id,
    subject: id,
    reference: id,
    state: choice('open', 'fulfilled', 'transferred', 'revoked'),
  },
  true,
);
ar('group', team, true);
ar('members', { group: record(team), revision }, true);
ar(
  'integrate',
  {
    delivery: record({
      group: id,
      inputs: list(digest, 64, 1),
      versions: list(version, 64, 1),
      evidence: many,
    }),
    revision,
  },
  true,
);
add(15, 'scan', {}, true);
add(15, 'files', { index, after });
add(15, 'source', { index, file, digest, after });
add(15, 'search', { index, query: text(128), after });
add(16, 'review', { run });
add(17, 'verify', { run, candidate: digest }, true);
add(18, 'prepare', { run, kind: choice('apply', 'undo', 'commit'), candidate: digest, proof: digest }, true);
add(18, 'confirm', { ticket: id, digest, decision: choice('approve', 'reject') }, true);
add(18, 'ticket', { ticket: id });
add(19, 'terminal', { run });
add(20, 'diagnostics');
// 1.0 ends here. The 1.1 wire format adds actions, never fields to an old action.
export const original = catalogue.slice();
add(8, 'find', { query: text(128), scope: choice('title', 'history'), after, watermark: nat });
add(
  16,
  'feedback',
  {
    run,
    session,
    revision,
    mode: choice('ask', 'plan', 'build'),
    text: text(8000),
    change: record({
      file,
      base: digest,
      candidate: digest,
      side: choice('base', 'candidate'),
      digest,
      line: pos,
      end: pos,
    }),
  },
  true,
);
export const second = catalogue.slice();
const approvalRef = record({ id, revision, digest });
add(11, 'modelScope', { approval: approvalRef }, false, ['approval']);
export const third = catalogue.slice();
add(3, 'chooseProject');
export const fourth = catalogue.slice();
add(8, 'branchHistory', { session, after: num(0, 12), watermark: nat });
export const fifth = catalogue.slice();
add(19, 'readiness');
add(19, 'toolTrace', { run });
export const sixth = catalogue.slice();
const clearTarget = { session, revision, watermark: nat };
add(8, 'clearPreview', clearTarget);
add(8, 'clearSession', { ...clearTarget, digest }, true);
export const clearPreviewSchema = record({
  ...clearTarget,
  project: id,
  trust: pos,
  draftRevision: nat,
  hasDraft: yes,
  intervention: yes,
  digest,
});
const amount = num(0, Number.MAX_SAFE_INTEGER);
const nullable = (schema: unknown) => ({ anyOf: [schema, { type: 'null' }] });
const capabilities = {
  skill: yes,
  mcp: choice('none', 'stdio', 'https'),
  language: yes,
};
export const readinessSchema = {
  oneOf: [
    record({ state: choice('absent', 'invalid', 'expired', 'expiring') }),
    record({
      state: { const: 'declared' },
      expires: num(1, Number.MAX_SAFE_INTEGER),
      model: choice('missing', 'matched', 'incompatible'),
      suite: choice('fixed', 'catalog', 'terminal', 'service'),
      files: num(1, 128),
      writable: num(1, 128),
      ...capabilities,
    }),
  ],
};
export const toolTraceSchema = record({
  run,
  approval: choice('unavailable', 'pending', 'approved', 'expired', 'rejected'),
  scope: nullable(record(capabilities)),
  operations: list(record({ ordinal: num(1, 64), result: yes, stop: yes })),
  terminal: nullable(
    record({
      generation: pos,
      expires: amount,
      verified: yes,
      service: choice('none', 'pending', 'review', 'stopped'),
      output: { const: 'digest-only' },
    }),
  ),
});
// A branch is an ordered sequence. Two identical exchanges are legitimate.
const exchange = record({ input: text(8000), answer: text(32768, 0) });
const turn = record(
  {
    id,
    session,
    revision,
    created: amount,
    mode: choice('ask', 'plan', 'build'),
    state: choice('queued', 'approval', 'paused', 'running', 'completed', 'cancelled', 'failed', 'review'),
    input: text(8000, 0),
    answer: text(32768, 0),
    reason: text(256),
    review: yes,
    terminal: yes,
  },
  ['reason'],
);
const current = record(
  {
    id,
    project: id,
    revision,
    created: amount,
    title: text(256),
    state: choice('open', 'archived'),
    parent: id,
  },
  ['parent'],
);
export const threadPageSchema = record(
  {
    current,
    total: nat,
    cursor: nat,
    next: nullable(pos),
    items: { type: 'array', items: turn, maxItems: 4 },
    branch: { type: 'array', items: exchange, maxItems: 12 },
    branchCount: num(1, 12),
  },
  ['branchCount'],
);
export const branchPageSchema = record({
  total: num(0, 12),
  cursor: nat,
  next: nullable(num(1, 11)),
  items: { type: 'array', items: exchange, maxItems: 4 },
});
export const modelScopeSchema = record({
  model: nullable(
    record({
      revision,
      provider: choice('local', 'go'),
      model: { type: 'string', pattern: '^[A-Za-z0-9_./:-]{1,128}$' },
      origin: { type: 'string', pattern: '^(https://opencode[.]ai|http://127[.]0[.]0[.]1:[0-9]{1,5})$' },
      rate: amount,
      tokens: amount,
      cost: amount,
    }),
  ),
  usage: record({ requests: amount, tokens: amount, reserved: amount, unknown: amount, cost: amount }),
  approval: nullable(
    record({
      id,
      revision,
      digest,
      expires: until,
      mode: choice('ask', 'plan', 'build'),
      promptUnits: nat,
      contextUnits: nullable(nat),
    }),
  ),
});
export function wire(version: string, commands: typeof catalogue) {
  return record(
    {
      version: { const: version },
      request: uuid,
      build: digest,
      instance: uuid,
      connection: uuid,
      activity: yes,
      project: id,
      trust: pos,
      generation: pos,
      body: { oneOf: commands.map((c) => c.schema) },
    },
    ['project', 'trust', 'generation'],
  );
}
export function routed(command: (typeof catalogue)[number]) {
  return !['pair', 'claim', 'projects', 'lock', 'hello', 'chooseProject'].includes(command.action);
}
export function local(commands: typeof catalogue) {
  return record({
    jsonrpc: { const: '2.0' },
    id: uuid,
    method: { const: 'workbench.v1' },
    params: record({
      project: id,
      trust: pos,
      generation: nat,
      body: {
        oneOf: commands.filter(routed).map((c) => c.schema),
      },
    }),
  });
}
export const originalRequest = wire('1.0.0', original);
export const originalIPC = local(original);
export const secondRequest = wire('1.1.0', second);
export const secondIPC = local(second);
export const thirdRequest = wire('1.2.0', third);
export const thirdIPC = local(third);
export const fourthRequest = wire('1.3.0', fourth);
export const fourthIPC = local(fourth);
export const fifthRequest = wire('1.4.0', fifth);
export const fifthIPC = local(fifth);
export const sixthRequest = wire('1.5.0', sixth);
export const sixthIPC = local(sixth);
export const requestSchema = wire('1.6.0', catalogue);
export const ipcSchema = local(catalogue);
export const replySchema = {
  oneOf: [
    record({ ok: { const: true }, request: uuid, result: { type: 'object', maxProperties: 64 } }),
    record({
      ok: { const: false },
      request: uuid,
      error: choice(
        'DENIED',
        'LOCKED',
        'VERSION',
        'CONFLICT',
        'INVALID',
        'BUDGET',
        'UNAVAILABLE',
        'REVIEW',
        'APPROVAL',
        'FAILED',
        'INTERRUPTED',
      ),
      accepted: choice('no', 'unknown'),
    }),
  ],
};
