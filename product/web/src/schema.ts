import origins from './provider-ids.json' with { type: 'json' };

type Shape = Record<string, unknown>;
const text = (maxLength: number, minLength = 1) => ({ type: 'string', minLength, maxLength });
const longText = (minLength = 0) => text(32768, minLength);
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
export const seventh = catalogue.slice();
add(4, 'addLocalProject');
add(4, 'showDirectory');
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
const readinessView = (count: number) => ({
  oneOf: [
    record({ state: choice('absent', 'invalid', 'expired', 'expiring') }),
    record({
      state: { const: 'declared' },
      expires: num(1, Number.MAX_SAFE_INTEGER),
      model: choice('missing', 'matched', 'incompatible'),
      suite: choice('fixed', 'catalog', 'terminal', 'service'),
      files: num(1, count),
      writable: num(1, count),
      ...capabilities,
    }),
  ],
});
export const readinessSchema = readinessView(128);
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
// Existing PD modes keep their wire meaning. Work is an explicit WB-only
// execution choice. Older commands and projections retain their own enum.
const conversationMode = choice('ask', 'plan', 'build', 'work');
const turn = record(
  {
    id,
    session,
    revision,
    created: amount,
    mode: conversationMode,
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
export const eighth = catalogue.slice();
const paging = { after, watermark: nat };
const filters = { session, run, task: id };
const actor = choice('user', 'main', 'worker', 'tool', 'approval', 'delivery', 'host');
const block = choice('dependency', 'approval', 'review', 'blocked', 'unknown', 'paused', 'intervention');
const activityFilters = { ...filters, agent: id, state: id, since: amount, before: amount };
const taskFilters = { ...filters, agent: id, state: id, block, search: text(96) };
add(
  6,
  'overview',
  { ...paging, session, run, scope: choice('all', 'attention', 'results', 'interventions') },
  false,
  ['session', 'run', 'scope'],
);
add(7, 'activity', { ...paging, ...activityFilters }, false, Object.keys(activityFilters));
add(12, 'tasks', { ...paging, ...taskFilters }, false, Object.keys(taskFilters));
add(12, 'execution', { ...paging, run, flow: choice('information', 'execution') });
// Keep every previous arm immutable. Only 1.9 accepts a model choice on a turn.
export const ninth = catalogue.slice();
const modelName = { type: 'string', pattern: '^[A-Za-z0-9_./:-]{1,128}$' };
const selection = { revision, connection: uuid, model: modelName };
for (const [i, cmd] of ninth.entries()) {
  if (cmd.action !== 'submit' && cmd.action !== 'feedback') continue;
  catalogue[i] = {
    ...cmd,
    schema: {
      ...cmd.schema,
      properties: {
        ...cmd.schema.properties,
        binding: record(selection, ['connection', 'model']),
      },
    },
  };
}
const providerId = choice(...Object.keys(origins));
const catalogModel = { type: 'string', pattern: '^[A-Za-z0-9_./:-]{0,128}$' };
const port = num(1024, 65535);
const connectionName = text(48);
const providerProtocol = choice('openai-completions', 'anthropic-messages', 'gemini');
const providerCategory = choice('official', 'aggregator', 'china', 'cloud', 'local');
add(11, 'modelConnections', { session }, false, ['session']);
add(11, 'modelCatalogue');
add(11, 'modelDiscover', { connection: uuid });
add(
  11,
  'modelConfigure',
  {
    revision: nat,
    name: connectionName,
    provider: providerId,
    storage: choice('system', 'temporary'),
    credential: { type: 'string', pattern: '^[!-~]{8,512}$' },
    model: modelName,
    models: list(modelName, 64),
    port,
    replace: uuid,
  },
  true,
  ['credential', 'storage', 'model', 'models', 'port', 'replace'],
);
add(11, 'modelDefault', { revision, connection: uuid }, true);
// WB 1.10 adds only reads. Keep the 1.9 overview arm (including its scope) intact.
export const tenth = catalogue.slice();
for (const [i, cmd] of tenth.entries()) {
  if (cmd.action !== 'overview') continue;
  catalogue[i] = {
    ...cmd,
    schema: {
      ...cmd.schema,
      properties: {
        ...cmd.schema.properties,
        scope: choice('all', 'attention', 'results', 'interventions', 'interruptions'),
      },
    },
  };
}
add(8, 'turnPoint', { session, run });
export const eleventh = catalogue.slice();
// WB 1.11 accepts only indices in an observed project and closed presets.
// Engine selection has no fields and never enters the product IPC.
add(4, 'chooseEngine');
add(19, 'buildOptions');
add(
  19,
  'configureBuild',
  {
    stamp: digest,
    files: list(nat, 128, 1),
    writable: list(nat, 128, 1),
    check: nat,
    duration: choice('hour', 'day', 'week'),
  },
  true,
);
const buildOptionsView = (count: number) =>
  record({
    stamp: digest,
    index: nat,
    engine: choice('missing', 'invalid', 'registered', 'unsupported'),
    platform: choice('linux', 'vz', 'wsl2', 'other'),
    source: choice('none', 'managed', 'external', 'invalid'),
    files: list(nat, count),
    writable: list(nat, count),
    check: nullable(nat),
    changed: yes,
    busy: yes,
  });
export const buildOptionsSchema = buildOptionsView(128);
const permissionMode = choice('ask', 'assist', 'full');
const preferences = {
  mode: conversationMode,
  send: choice('enter', 'modifier'),
  theme: choice('system', 'light', 'dark'),
  language: choice('zh', 'en'),
  compact: yes,
};
export const preferencesSchema = record({ revision: nat, ...preferences });
// WB 1.18 adds the profile default for permissions. Keep the 1.17 response
// shape above immutable so an older browser can continue to negotiate it.
export const preferencesSchema18 = record({ revision: nat, ...preferences, permission: permissionMode });
add(4, 'preferences');
add(4, 'setPreferences', { revision: nat, ...preferences, mode: choice('ask', 'plan', 'build') }, true);
add(
  11,
  'setBudget',
  {
    revision,
    tokens: num(1, 1000000000),
    cost: num(1, 1000000000),
    rate: num(1, 1000000000),
    previous: record({ tokens: pos, cost: pos, rate: pos }),
  },
  true,
);

export const twelfth = catalogue.slice();
// Only the host can choose the default scope. Installation is never a Web command.
add(19, 'buildDefaults');
add(19, 'prepareBuild', { stamp: digest }, true);
export const buildDefaultsSchema = record({
  stamp: digest,
  state: choice(
    'installing',
    'checking',
    'disabled',
    'failed',
    'review',
    'model',
    'manual',
    'busy',
    'empty',
    'prepare',
    'ready',
    'invalid',
    'unsupported',
    'missing',
  ),
});

export const thirteenth = catalogue.slice();
// WB 1.13 carries only a thumbnail (96 x 96 RGBA bytes in base64) or the
// empty string. Never send a file name, URL, original image or EXIF data.
const personal = {
  revision: nat,
  nickname: { ...text(32), pattern: '^[^\\u0000-\\u001f\\u007f-\\u009f]+$' },
  avatar: choice('initials', 'blue', 'violet', 'green', 'orange'),
  photo: { ...text(49152, 0), pattern: '^(?:[A-Za-z0-9+/]{49152})?$' },
};
export const personalProfileSchema = record(personal);
add(4, 'personalProfile');
add(4, 'setPersonalProfile', personal, true);

export const fourteenth = catalogue.slice();
for (const [i, cmd] of fourteenth.entries()) {
  if (!['submit', 'feedback', 'setPreferences'].includes(cmd.action)) continue;
  catalogue[i] = {
    ...cmd,
    schema: {
      ...cmd.schema,
      properties: { ...cmd.schema.properties, mode: conversationMode },
    },
  };
}
export const fifteenth = catalogue.slice();
// One read-only view per engineering run. Raw prompts, arguments and tool
// output never cross the browser boundary.
add(12, 'workerThread', { session, run });
export const sixteenth = catalogue.slice();
// Existing snapshot callers keep their chronological ordering. The sidebar
// opts in before pagination, so a pin beyond the first page is still visible.
for (const [i, cmd] of sixteenth.entries()) {
  if (cmd.action === 'snapshot')
    catalogue[i] = {
      ...cmd,
      schema: { ...cmd.schema, properties: { ...cmd.schema.properties, pinFirst: yes } },
    };
}
add(8, 'pinSession', { session, revision, pinned: yes }, true);
add(8, 'renameSession', { session, revision, title: text(120) }, true);
export const seventeenth = catalogue.slice();
for (const [i, cmd] of seventeenth.entries()) {
  const properties = { ...cmd.schema.properties };
  if (cmd.action === 'modelConnections') properties['includePermission'] = yes;
  else if (cmd.action === 'submit' || cmd.action === 'feedback')
    properties['binding'] = record({ ...selection, initialPermission: choice('assist', 'full') }, [
      'connection',
      'model',
      'initialPermission',
    ]);
  else if (['decide', 'verify', 'prepare', 'confirm'].includes(cmd.action))
    properties['automatic'] = revision;
  else continue;
  catalogue[i] = { ...cmd, schema: { ...cmd.schema, properties } };
}
add(
  11,
  'setSessionPermission',
  {
    session,
    revision: nat,
    mode: permissionMode,
    binding: record(selection, ['connection', 'model']),
  },
  true,
);
// WB 1.17 is the session-permission contract. WB 1.18 extends only the
// profile preferences actions with a default permission for new chats.
export const eighteenth = catalogue.slice();
for (const [i, cmd] of eighteenth.entries()) {
  if (cmd.action !== 'setPreferences') continue;
  catalogue[i] = {
    ...cmd,
    schema: {
      ...cmd.schema,
      properties: { ...cmd.schema.properties, permission: permissionMode },
      required: [...new Set([...cmd.schema.required, 'permission'])],
    },
  };
}
export const nineteenth = catalogue.slice();
add(
  19,
  'turnPreview',
  { text: text(8000), mode: choice('build', 'work'), binding: record(selection, ['connection', 'model']) },
  false,
  ['binding'],
);
// WB 1.20 resolves a Worker conversation without side effects. Linking it
// is a separate, idempotent user-initiated create command.
export const twentieth = catalogue.slice();
const workerSource = { session, run, role: choice('developer', 'reviewer') };
add(8, 'workerSession', workerSource);
for (const [i, cmd] of twentieth.entries()) {
  if (cmd.action === 'create')
    catalogue[i] = {
      ...cmd,
      schema: { ...cmd.schema, properties: { ...cmd.schema.properties, worker: record(workerSource) } },
    };
}
// WB 1.21. Zero requests a single combined confirmation. Positive values
// name the full-access permission revision for this new message only.
export const twentyFirst = catalogue.slice();
for (const [i, cmd] of twentyFirst.entries()) {
  if (!['submit', 'feedback', 'decide'].includes(cmd.action)) continue;
  const properties = { ...cmd.schema.properties };
  properties['saveToProject'] = cmd.action === 'decide' ? { const: true } : nat;
  catalogue[i] = { ...cmd, schema: { ...cmd.schema, properties } };
}
// WB 1.22 looks up a single recorded call. No path, command or arguments
// supplied by the browser can participate in the lookup.
export const twentySecond = catalogue.slice();
const step = { session, run, ordinal: num(1, 32) };
const step35 = { session, run, ordinal: num(1, 256) };
add(12, 'workerStep', step);

// WB 1.23 looks up a project-relative reply link against one scan. A
// normal file only returns its index entry. Images are read on demand.
export const twentyThird = catalogue.slice();
const replyPath = { ...file, pattern: String.raw`^(?![./])(?!.+\/[./])(?!.*\/$)[^:\\\u0000-\u001f]+$` };
const part = num(0, 31);
add(15, 'replyFile', { index, file: replyPath, part });
const location = { index, file: replyPath, digest, size: nat };
export const replyFileSchema = record({
  project: id,
  trust: pos,
  generation: pos,
  ...location,
  part,
  image: nullable(
    record({
      type: choice('image/png', 'image/jpeg', 'image/webp'),
      data: { ...text(174764), pattern: '^[A-Za-z0-9+/]+={0,2}$' },
    }),
  ),
});
// WB 1.24. The browser can identify a task and request a retry, never
// replace the approved objective, tool or parent of a temporary assignment.
export const twentyFourth = catalogue.slice();
add(12, 'developmentTeam', { session, run });
add(10, 'retrySubagent', { session, run, subagent: uuid, revision }, true);
for (const [i, cmd] of twentyFourth.entries()) {
  if (!['workerSession', 'create'].includes(cmd.action)) continue;
  const properties = { ...cmd.schema.properties };
  if (cmd.action === 'workerSession') properties['workerId'] = uuid;
  else properties['worker'] = record({ ...workerSource, workerId: uuid }, ['workerId']);
  catalogue[i] = { ...cmd, schema: { ...cmd.schema, properties } };
}
// Each queued instruction is still an ordinary run. Routing may only name
// an existing message, never replace its payload or its approved scope.
export const twentyFifth = catalogue.slice();
const followUp = choice('queue', 'steer');
export const preferencesSchema25 = {
  ...preferencesSchema18,
  properties: { ...preferencesSchema18.properties, followUp },
};
for (const [i, cmd] of twentyFifth.entries()) {
  if (cmd.action !== 'submit' && cmd.action !== 'setPreferences') continue;
  const properties = { ...cmd.schema.properties };
  properties['followUp'] =
    cmd.action === 'submit' ? record({ target: run, mode: choice('queue', 'steer', 'auto') }) : followUp;
  catalogue[i] = { ...cmd, schema: { ...cmd.schema, properties } };
}
add(
  9,
  'routeMessage',
  { session, run, target: run, revision, mode: choice('queue', 'steer', 'remove') },
  true,
);
// The public conversation family and the individual operation are distinct:
// a Main discussion is a text operation inside a Super conversation.
export const twentySixth = catalogue.slice();
const family = choice('super', 'direct');
for (const [i, cmd] of twentySixth.entries()) {
  if (cmd.action !== 'submit' && cmd.action !== 'feedback') continue;
  catalogue[i] = { ...cmd, schema: { ...cmd.schema, properties: { ...cmd.schema.properties, family } } };
}
add(
  9,
  'moveMessage',
  { session, run, revision, over: run, order: list(record({ id, revision }), 64, 1) },
  true,
);
// WB 1.27. A client can accept only the host's exact, one-turn offer.
export const twentySeventh = catalogue.slice();
export const maxTeamSize = 8;
export const minRequests = 6;
export const maxRequests = 32;
const policy = {
  revision: nat,
  workers: num(1, maxTeamSize),
  subagents: num(0, maxTeamSize),
  requests: num(minRequests, maxRequests),
  ask: yes,
};
export const budgetPolicySchema = record(policy);
export const budgetCenterSchema = record({
  policy: budgetPolicySchema,
  defaults: budgetPolicySchema,
  maxTeamSize: { const: maxTeamSize },
  minRequests: { const: minRequests },
  maxRequests: { const: maxRequests },
});
add(11, 'budgetCenter');
add(11, 'setBudgetPolicy', policy, true);
add(9, 'decideBudget', { session, run, revision, decision: choice('approve', 'decline') }, true);
for (const [i, cmd] of twentySeventh.entries()) {
  if (cmd.action !== 'submit' && cmd.action !== 'feedback') continue;
  catalogue[i] = {
    ...cmd,
    schema: { ...cmd.schema, properties: { ...cmd.schema.properties, budgetPrompt: { const: true } } },
  };
}
// WB 1.28. Omission delegates effort to the provider. A window is a
// per-request ceiling, never a grant to spend additional project funds.
export const twentyEighth = catalogue.slice();
const effort = choice('off', 'low', 'medium', 'high', 'xhigh', 'max');
const windowSize = num(8192, 1048576);
const tuning = { reasoning: effort, contextWindow: windowSize };
for (const [i, cmd] of twentyEighth.entries()) {
  if (cmd.action !== 'submit' && cmd.action !== 'feedback') continue;
  const binding = record({ ...selection, initialPermission: choice('assist', 'full'), ...tuning }, [
    'connection',
    'model',
    'initialPermission',
    'reasoning',
    'contextWindow',
  ]);
  catalogue[i] = { ...cmd, schema: { ...cmd.schema, properties: { ...cmd.schema.properties, binding } } };
}
const developmentTeamView = (maxMembers: number, count = 128, handoffs = false) =>
  record({
    project: id,
    trust: pos,
    generation: pos,
    cursor: nat,
    session,
    run,
    members: list(
      record(
        {
          workerId: uuid,
          module: text(96),
          files: list(file, count),
          history: list(run, 32),
          ...(handoffs && { continuedIn: run }),
        },
        ['continuedIn'],
      ),
      maxMembers,
    ),
    steps: list(
      record({
        id: uuid,
        workerId: uuid,
        role: choice('worker', 'subagent'),
        title: text(256),
        files: list(file, count),
        state: choice('running', 'completed', 'interrupted', 'failed', 'cancelled'),
        revision: pos,
        summary: text(2048, 0),
        attempt: pos,
        started: until,
        retryUntil: num(0, Number.MAX_SAFE_INTEGER),
      }),
      16,
    ),
  });
export const developmentTeamSchema = developmentTeamView(4);
export const developmentTeamSchema27 = developmentTeamView(maxTeamSize);
export const workerSessionSchema = record({
  project: id,
  trust: pos,
  generation: pos,
  ...workerSource,
  id: nullable(session),
});
const turnPreviewView = (count: number, extraIssues: string[] = []) =>
  record({
    kind: choice('inspect', 'change'),
    files: list(file, count),
    writable: list(file, count),
    required: list(file, count),
    check: choice('none', 'file', 'suite', 'service', 'terminal'),
    covered: list(file, count),
    tools: nat,
    available: nat,
    requests: nat,
    tokens: nat,
    cost: amount,
    environment: choice('snapshot', 'container', 'bridge', 'unavailable'),
    issue: choice(
      'none',
      'scope',
      'coverage',
      'budget',
      'environment',
      'model',
      'ambiguous',
      'exists',
      'limit',
      'stale',
      ...extraIssues,
    ),
  });
const workTool = choice('read', 'edit', 'test', 'skill', 'symbols', 'mcp_query', 'other');
const workerStepView = (fields: typeof step, source: number, patch: number) =>
  record({
    project: id,
    trust: pos,
    generation: pos,
    cursor: nat,
    ...fields,
    name: workTool,
    file: nullable(file),
    at: amount,
    status: choice('requested', 'returned', 'passed', 'failed'),
    source: nullable(text(source, 0)),
    patch: nullable(text(patch)),
    aggregate: yes,
    created: yes,
    command: nullable(text(3072)),
    exit: nullable(num(0, 255)),
  });
export const workerStepSchema = workerStepView(step, 8192, 16384);
export const workerStepSchema35 = workerStepView(step35, 65536, 65536);
const workerMessagesView = (objectiveMax = 8192, summaryMax = 8192) =>
  record({
    assignment: nullable(record({ objective: text(objectiveMax), criteria: text(2048, 0), at: amount })),
    report: nullable(record({ summary: text(summaryMax), at: amount })),
  });
const workerMessages = workerMessagesView();
export const turnPreviewSchema = turnPreviewView(128);
const workerCalls = (maxItems: number, terminal = false) => ({
  type: 'array',
  maxItems,
  items: record(
    {
      name: workTool,
      at: amount,
      file: nullable(file),
      ...(terminal && { shell: choice('bash', 'powershell') }),
    },
    ['shell'],
  ),
});
const workerThreadView = (calls: number, operations: number, inputMax = 8000, messages = workerMessages) =>
  record({
    project: id,
    trust: pos,
    generation: pos,
    cursor: nat,
    session,
    run,
    created: amount,
    state: turn.properties['state'],
    mode: choice('build', 'work'),
    input: text(inputMax, 0),
    developer: messages,
    reviewer: nullable(messages),
    calls: workerCalls(calls),
    operations: {
      type: 'array',
      maxItems: operations,
      items: record({ name: workTool, test: nullable(choice('passed', 'failed')) }),
    },
    files: list(file, 128),
  });
export const workerThreadSchema = workerThreadView(32, 64);
export const workerThreadSchema35 = workerThreadView(256, 256);
export const workerThreadSchema36 = workerThreadView(256, 256, 32768, workerMessagesView(32768, 32768));
const connectionFields = {
  id: uuid,
  name: connectionName,
  model: modelName,
  models: list(modelName, 64),
  provider: providerId,
  storage: choice('system', 'temporary', 'local'),
  ready: yes,
  port,
};
export const previousModelConnectionsSchema = record({
  revision: nat,
  current: nullable(uuid),
  ready: yes,
  selected: nullable(uuid),
  selectedModel: nullable(modelName),
  items: list(record(connectionFields, ['port', 'models']), 16),
});
export const modelConnectionsSchema = record(
  {
    ...previousModelConnectionsSchema.properties,
    permission: record(
      {
        session,
        revision: nat,
        mode: permissionMode,
        connection: uuid,
        provider: providerId,
        model: modelName,
      },
      ['connection', 'provider', 'model'],
    ),
  },
  ['permission'],
);
const modelKey = { provider: providerId, model: modelName };
export const modelConnectionsSchema28 = {
  ...modelConnectionsSchema,
  properties: {
    ...modelConnectionsSchema.properties,
    capabilities: list(record({ ...modelKey, window: windowSize, efforts: list(effort, 6) }), 256),
    fallbackWindow: windowSize,
    selectedTuning: record({ ...modelKey, ...tuning }, ['reasoning', 'contextWindow']),
  },
};
// WB 1.29 keeps discovery scoped to a saved connection. Two accounts
// serving the same model ID can expose different reasoning controls.
export const modelConnectionsSchema29 = {
  ...modelConnectionsSchema28,
  properties: {
    ...modelConnectionsSchema28.properties,
    items: list(
      record(
        {
          ...connectionFields,
          reportedEfforts: list(record({ model: modelName, efforts: list(effort, 6, 1) }), 64, 1),
        },
        ['port', 'models', 'reportedEfforts'],
      ),
      16,
    ),
  },
};
// WB 1.30. An exact override retains the preceding slider position. The
// effective token limit remains the only window used for execution.
export const twentyNinth = catalogue.slice();
export const thirtieth = catalogue.slice();
function withPreset(schema: ReturnType<typeof record>) {
  return {
    ...schema,
    properties: { ...schema.properties, contextPreset: num(1, 4) },
    dependentRequired: { contextPreset: ['contextWindow'] },
  };
}
for (const [i, cmd] of thirtieth.entries()) {
  if (cmd.action !== 'submit' && cmd.action !== 'feedback') continue;
  const binding = withPreset(cmd.schema.properties['binding'] as ReturnType<typeof record>);
  catalogue[i] = { ...cmd, schema: { ...cmd.schema, properties: { ...cmd.schema.properties, binding } } };
}
export const modelConnectionsSchema30 = {
  ...modelConnectionsSchema29,
  properties: {
    ...modelConnectionsSchema29.properties,
    selectedTuning: withPreset(modelConnectionsSchema28.properties.selectedTuning),
  },
};
// WB 1.31 stores only the project-scoped workbench layout. The payload is a
// presentation projection. It deliberately excludes drafts, model bindings,
// permissions and execution state. Panel identities are stable references
// that the host validates again when a layout is restored.
const layoutPage = choice(
  'board',
  'activity',
  'execution',
  'tree',
  'agents',
  'results',
  'team',
  'chat',
  'files',
  'approval',
  'collaboration',
  'recovery',
  'health',
  'intervention',
  'changes',
  'tasks',
  'evidence',
  'worker',
  'settings',
  'details',
  'environment',
  'projects',
  'web',
);
const layoutPanelSchema = record(
  {
    id,
    page: layoutPage,
    session,
    run,
    workerId: uuid,
    role: choice('developer', 'reviewer'),
    workerSession: session,
    index: nat,
    file: text(512),
    digest,
    title: text(256),
    name: text(120),
    query: text(256),
    scroll: nat,
  },
  [
    'session',
    'run',
    'workerId',
    'role',
    'workerSession',
    'index',
    'file',
    'digest',
    'title',
    'name',
    'query',
    'scroll',
  ],
);
const layoutGroupSchema = record(
  {
    id,
    tabs: list(layoutPanelSchema, 32, 1),
    active: id,
    scroll: nat,
  },
  ['active', 'scroll'],
);
const layoutSplitSchema = record({
  id,
  parent: id,
  axis: choice('horizontal', 'vertical'),
  ratio: num(15, 85),
});
export const layoutSchema31 = record({
  root: id,
  groups: list(layoutGroupSchema, 8, 1),
  splits: list(layoutSplitSchema, 8),
});
export const layoutViewSchema31 = record({
  project: id,
  trust: pos,
  generation: pos,
  cursor: nat,
  revision: nat,
  layout: nullable(layoutSchema31),
});
// WB 1.31 keeps the previous wire shape intact and adds project layout
// persistence as two explicit actions.
export const thirtyFirst = catalogue.slice();
add(4, 'layout');
add(4, 'setLayout', { revision: nat, layout: layoutSchema31 }, true);

// WB 1.32 adds presentation-only fields. A WB 1.31 layout remains readable.
export const thirtySecond = catalogue.slice();
const panel32 = record({
  ...layoutPanelSchema.properties,
  kind: choice('primary', 'start', 'unavailable'),
  shortcuts: list(layoutPage, 23),
  editor: id,
  task: id,
  tab: nat,
});
panel32.required = layoutPanelSchema.required;
const group32 = {
  ...layoutGroupSchema,
  properties: { ...layoutGroupSchema.properties, tabs: list(panel32, 32, 1) },
};
export const layoutSchema32 = record(
  {
    ...layoutSchema31.properties,
    groups: list(group32, 8, 1),
    active: id,
    visible: yes,
    collapsed: yes,
    automatic: yes,
  },
  ['active', 'visible', 'collapsed', 'automatic'],
);
export const layoutViewSchema32 = {
  ...layoutViewSchema31,
  properties: { ...layoutViewSchema31.properties, layout: nullable(layoutSchema32) },
};
catalogue.pop();
add(4, 'setLayout', { revision: nat, layout: layoutSchema32 }, true);

// WB 1.33 annotates the existing feedback anchor. All additional lines
// share its run, immutable base and candidate, and the same send intent.
export const thirtyThird = catalogue.slice();
for (const [i, cmd] of thirtyThird.entries()) {
  if (cmd.action !== 'feedback') continue;
  const old = cmd.schema.properties['change'] as ReturnType<typeof record>;
  const { base: _base, candidate: _candidate, ...position } = old.properties;
  const annotation = { note: text(1024), workerId: uuid };
  const change = {
    ...record(
      {
        ...old.properties,
        ...annotation,
        additional: list(record({ ...position, ...annotation }, ['workerId']), 31, 1),
      },
      ['note', 'workerId', 'additional'],
    ),
    dependentRequired: { additional: ['note'], workerId: ['note'] },
  };
  catalogue[i] = { ...cmd, schema: { ...cmd.schema, properties: { ...cmd.schema.properties, change } } };
}

// Optional reading anchors are display hints, never authority to open a run.
export const thirtyFourth = catalogue.slice();
const distance = num(-2147483647);
const panel34 = {
  ...panel32,
  properties: {
    ...panel32.properties,
    bookmark: record({ id: run, ordinal: nat, top: distance }),
    line: pos,
    reviewPoint: record(
      {
        run,
        candidate: digest,
        index: nat,
        top: distance,
        expanded: yes,
        line: pos,
        side: choice('base', 'candidate'),
      },
      ['line', 'side'],
    ),
  },
};
const group34 = { ...group32, properties: { ...group32.properties, tabs: list(panel34, 32, 1) } };
export const layoutSchema = {
  ...layoutSchema32,
  properties: { ...layoutSchema32.properties, groups: list(group34, 8, 1) },
};
export const layoutViewSchema = {
  ...layoutViewSchema32,
  properties: { ...layoutViewSchema32.properties, layout: nullable(layoutSchema) },
};
catalogue.pop();
add(4, 'setLayout', { revision: nat, layout: layoutSchema }, true);

export const modelCatalogueSchema = record({
  providers: list(
    record({
      id: providerId,
      name: text(64),
      nameZh: text(64),
      defaultModel: catalogModel,
      models: list(modelName, 16),
      discoverable: yes,
      requiresCredential: yes,
      local: yes,
      protocol: providerProtocol,
      category: providerCategory,
    }),
    256,
  ),
});
export const modelDiscoverySchema = record({
  connection: uuid,
  provider: providerId,
  revision: nat,
  models: list(modelName, 512),
  truncated: yes,
});
const windowFields = { project: id, trust: pos, generation: pos, cursor: nat, next: nullable(pos) };
const base = { run, session, mode: conversationMode };
const status = choice(
  'queued',
  'approval',
  'paused',
  'running',
  'completed',
  'cancelled',
  'failed',
  'review',
);
// The ordinal counts eligible turns from the oldest, like WB08 bookmarks.
export const turnPointSchema = record({
  project: id,
  trust: pos,
  generation: pos,
  cursor: nat,
  ...base,
  state: status,
  revision,
  ordinal: nat,
  model: nullable(modelName),
  usage: choice('none', 'reserved', 'settled', 'unknown'),
  partial: text(32768, 0),
});
const evidence = choice('missing', 'observed', 'pending', 'passed', 'failed', 'stale', 'unknown');
const attention = choice(
  'disclose',
  'execute',
  'intervention',
  'inspect',
  'failed',
  'verify',
  'apply',
  'undo',
  'commit',
  'delivery',
  'resume',
);
const worker = record({
  id,
  generation: nat,
  attempt: nat,
  state: choice('reserved', 'running', 'review', 'settled', 'cancelled'),
});
const counts = record({ total: nat, running: nat, completed: nat, blocked: nat, waiting: nat });
const assignment = { task: id, profile: id, generation: nat, attempt: nullable(nat) };
const result = record({
  candidate: digest,
  files: nat,
  tests: nat,
  proof: evidence,
  job: nullable(id),
  ticket: nullable(id),
  kind: nullable(choice('apply', 'undo', 'commit')),
  delivery: nullable(id),
});
const summary = record({
  ...base,
  state: status,
  created: amount,
  updated: nullable(amount),
  tasks: counts,
  workers: nat,
  current: nullable(record(assignment)),
  block: nullable(block),
  proofs: nat,
  result: nullable(result),
  attention: nullable(attention),
  approval: nullable(nat),
  recheck: nullable(run),
});
export const overviewSchema = record({
  ...windowFields,
  total: nat,
  items: list(summary, 16),
  tasks: counts,
  workers: nat,
  running: nat,
  lastResult: nullable(summary),
  pending: nat,
  checking: nat,
  interventions: list(session, 32),
  interventionCount: nat,
  activities: nat,
  partial: yes,
  model: yes,
  indexed: yes,
});
export const activitySchema = record({
  ...windowFields,
  items: list(
    record({
      sequence: pos,
      at: amount,
      run: nullable(run),
      session: nullable(session),
      task: nullable(id),
      mode: nullable(base.mode),
      agent: actor,
      kind: choice(
        'conversation',
        'request',
        'run',
        'approval',
        'plan',
        'organization',
        'task',
        'assignment',
        'attempt',
        'tool',
        'intervention',
        'candidate',
        'verification',
        'delivery',
        'collaboration',
        'recovery',
      ),
      state: id,
      proof: evidence,
      reference: nullable(id),
      count: pos,
    }),
    64,
  ),
});
export const tasksSchema = record({
  ...windowFields,
  total: nat,
  items: list(
    record({
      ...base,
      id,
      goal: nullable(id),
      plan: nullable(id),
      stream: nullable(id),
      revision: pos,
      generation: nat,
      profile: id,
      state: id,
      block: nullable(block),
      updated: nullable(amount),
      requires: nullable(list(id, 1024)),
      missing: nat,
      workers: list(worker, 64),
      attempts: nat,
      proofs: nat,
      proof: evidence,
      transfers: nat,
      requests: nat,
      intervention: nullable(id),
      checks: nat,
      verdict: nullable(id),
    }),
    32,
  ),
});
const node = record({
  kind: choice(
    'goal',
    'context',
    'plan',
    'run',
    'approval',
    'task',
    'worker',
    'tool',
    'candidate',
    'verification',
    'delivery',
    'decision',
  ),
  id,
  state: id,
  owner: id,
  attempt: nullable(nat),
  updated: nullable(amount),
  proof: evidence,
  block: nullable(block),
  task: nullable(id),
});
export const executionSchema = record({
  ...windowFields,
  ...base,
  flow: choice('information', 'execution'),
  total: nat,
  missing: nat,
  items: list(
    record({
      source: nullable(node),
      target: node,
      edge: choice(
        'origin',
        'context',
        'input',
        'produces',
        'requires',
        'authorizes',
        'assigns',
        'checks',
        'decides',
        'delivers',
        'unsynced',
      ),
    }),
    48,
  ),
});
export const previousThreadPageSchema = record(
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
export const deliveryThreadPageSchema = {
  ...previousThreadPageSchema,
  properties: {
    ...previousThreadPageSchema.properties,
    items: {
      type: 'array',
      maxItems: 4,
      items: {
        ...turn,
        properties: {
          ...turn.properties,
          delivery: choice('ask', 'working', 'saved', 'stopped', 'conflict', 'uncertain', 'undone'),
        },
      },
    },
  },
};
const turns = deliveryThreadPageSchema.properties.items;
export const threadPageSchema = {
  ...deliveryThreadPageSchema,
  properties: {
    ...deliveryThreadPageSchema.properties,
    items: {
      ...turns,
      items: {
        ...turns.items,
        properties: { ...turns.items.properties, webPage: record(location) },
      },
    },
  },
};
const currentTurns = threadPageSchema.properties.items;
const queueRow = {
  id,
  target: run,
  revision,
  text: text(512),
  mode: followUp,
  canSteer: yes,
  workerId: uuid,
  byMain: yes,
};
export const threadPageSchema25 = {
  ...threadPageSchema,
  properties: {
    ...threadPageSchema.properties,
    queue: list(record(queueRow, ['workerId']), 64),
    items: {
      ...currentTurns,
      items: {
        ...currentTurns.items,
        properties: {
          ...currentTurns.items.properties,
          routed: choice('guided', 'removed'),
        },
      },
    },
  },
};
const turns25 = threadPageSchema25.properties.items;
export const threadPageSchema26 = {
  ...threadPageSchema25,
  properties: {
    ...threadPageSchema25.properties,
    family,
    activeWork: run,
    items: {
      ...turns25,
      items: {
        ...turns25.items,
        properties: {
          ...turns25.items.properties,
          dispatch: record(
            { target: run, state: choice('scheduled', 'updating', 'included'), workerId: uuid },
            ['workerId'],
          ),
        },
      },
    },
  },
};
export const threadPageSchema27 = {
  ...threadPageSchema26,
  properties: {
    ...threadPageSchema26.properties,
    budgetRequest: record({
      run,
      revision,
      current: policy.workers,
      requested: policy.workers,
      files: list(file, maxTeamSize, 2),
      expires: until,
    }),
  },
};
export const threadPageSchema28 = {
  ...threadPageSchema27,
  properties: {
    ...threadPageSchema27.properties,
    contextUsage: record(
      {
        run,
        window: windowSize,
        kept: nat,
        excerpts: nat,
        omitted: nat,
        system: nat,
        tools: nat,
        messages: nat,
        output: nat,
        input: nat,
      },
      ['input'],
    ),
  },
};
const longTurn = {
  ...threadPageSchema28.properties.items.items,
  properties: {
    ...threadPageSchema28.properties.items.items.properties,
    input: longText(),
    answer: text(32768, 0),
  },
};
const longExchange = record({ input: longText(1), answer: text(32768, 0) });
export const threadPageSchema36 = {
  ...threadPageSchema28,
  properties: {
    ...threadPageSchema28.properties,
    items: { ...threadPageSchema28.properties.items, items: longTurn },
    branch: { type: 'array', items: longExchange, maxItems: 12 },
  },
};
export const branchPageSchema = record({
  total: num(0, 12),
  cursor: nat,
  next: nullable(num(1, 11)),
  items: { type: 'array', items: exchange, maxItems: 4 },
});
export const branchPageSchema36 = {
  ...branchPageSchema,
  properties: {
    ...branchPageSchema.properties,
    items: { type: 'array', items: longExchange, maxItems: 4 },
  },
};
const legacyScope = (mode: typeof conversationMode) =>
  record({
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
        mode,
        promptUnits: nat,
        contextUnits: nullable(nat),
      }),
    ),
  });
export const legacyModelScopeSchema = legacyScope(choice('ask', 'plan', 'build'));
const currentScope = legacyScope(conversationMode);
const modelTerms = { revision, provider: providerId, model: modelName, tokens: pos, rate: pos, cost: pos };
// The extended binding is only used by the host and its execution guest.
// No web command accepts this record or its endpoint.
export const modelBindingSchema = record({ ...modelTerms, project: id, endpoint: text(4096) });
export const modelScopeSchema = {
  ...currentScope,
  properties: {
    ...currentScope.properties,
    model: nullable(
      record({
        ...modelTerms,
        origin: { type: 'string', pattern: '^(https://[a-z0-9.-]+|http://127[.]0[.]0[.]1:[0-9]{1,5})$' },
      }),
    ),
  },
};
// Only these shared enum references vary in the pinned, pre-1.14 read schemas.
export function priorProjection<T>(schema: T): T {
  return JSON.parse(
    JSON.stringify(schema, (_, value) =>
      value === conversationMode ? choice('ask', 'plan', 'build') : value,
    ),
  );
}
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
  return ![
    'pair',
    'claim',
    'projects',
    'lock',
    'hello',
    'chooseProject',
    'addLocalProject',
    'showDirectory',
    'chooseEngine',
  ].includes(command.action);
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
export const seventhRequest = wire('1.6.0', seventh);
export const seventhIPC = local(seventh);
export const eighthRequest = wire('1.7.0', eighth);
export const eighthIPC = local(eighth);
export const ninthRequest = wire('1.8.0', ninth);
export const ninthIPC = local(ninth);
export const tenthRequest = wire('1.9.0', tenth);
export const tenthIPC = local(tenth);
export const eleventhRequest = wire('1.10.0', eleventh);
export const eleventhIPC = local(eleventh);
export const twelfthRequest = wire('1.11.0', twelfth);
export const twelfthIPC = local(twelfth);
export const thirteenthRequest = wire('1.12.0', thirteenth);
export const thirteenthIPC = local(thirteenth);
export const fourteenthRequest = wire('1.13.0', fourteenth);
export const fourteenthIPC = local(fourteenth);
export const fifteenthRequest = wire('1.14.0', fifteenth);
export const fifteenthIPC = local(fifteenth);
export const sixteenthRequest = wire('1.15.0', sixteenth);
export const sixteenthIPC = local(sixteenth);
export const seventeenthRequest = wire('1.16.0', seventeenth);
export const seventeenthIPC = local(seventeenth);
export const eighteenthRequest = wire('1.17.0', eighteenth);
export const eighteenthIPC = local(eighteenth);
export const nineteenthRequest = wire('1.18.0', nineteenth);
export const nineteenthIPC = local(nineteenth);
export const twentiethRequest = wire('1.19.0', twentieth);
export const twentiethIPC = local(twentieth);
export const twentyFirstRequest = wire('1.20.0', twentyFirst);
export const twentyFirstIPC = local(twentyFirst);
export const twentySecondRequest = wire('1.21.0', twentySecond);
export const twentySecondIPC = local(twentySecond);
export const twentyThirdRequest = wire('1.22.0', twentyThird);
export const twentyThirdIPC = local(twentyThird);
export const twentyFourthRequest = wire('1.23.0', twentyFourth);
export const twentyFourthIPC = local(twentyFourth);
export const twentyFifthRequest = wire('1.24.0', twentyFifth);
export const twentyFifthIPC = local(twentyFifth);
export const twentySixthRequest = wire('1.25.0', twentySixth);
export const twentySixthIPC = local(twentySixth);
export const twentySeventhRequest = wire('1.26.0', twentySeventh);
export const twentySeventhIPC = local(twentySeventh);
export const twentyEighthRequest = wire('1.27.0', twentyEighth);
export const twentyEighthIPC = local(twentyEighth);
export const twentyNinthRequest = wire('1.28.0', twentyNinth);
export const twentyNinthIPC = local(twentyNinth);
export const thirtiethRequest = wire('1.29.0', thirtieth);
export const thirtiethIPC = local(thirtieth);
export const thirtyFirstRequest = wire('1.30.0', thirtyFirst);
export const thirtyFirstIPC = local(thirtyFirst);
export const thirtySecondRequest = wire('1.31.0', thirtySecond);
export const thirtySecondIPC = local(thirtySecond);
export const thirtyThirdRequest = wire('1.32.0', thirtyThird);
export const thirtyThirdIPC = local(thirtyThird);
export const thirtyFourthRequest = wire('1.33.0', thirtyFourth);
export const thirtyFourthIPC = local(thirtyFourth);
// WB 1.35 raises the diagnostic projection capacity. Earlier locks retain
// their exact 32-step and 8/16 KiB limits for compatibility.
export const latestCatalogue = catalogue.map((command) =>
  command.action === 'workerStep'
    ? { ...command, schema: record({ action: { const: 'workerStep' }, ...step35 }) }
    : command,
);
// WB 1.36 carries the full product turn through the browser boundary. Older
// locks remain byte-for-byte unchanged, while the new projection widens only
// user-authored text and worker conversation fields. Host-side PD09 and RT04
// still enforce their own validated limits after this transport step.
export const catalogue36 = latestCatalogue.map((command) => {
  if (command.action === 'turnPreview') {
    const binding = record({ ...selection, contextWindow: windowSize }, [
      'connection',
      'model',
      'contextWindow',
    ]);
    return {
      ...command,
      schema: { ...command.schema, properties: { ...command.schema.properties, text: longText(1), binding } },
    };
  }
  if (command.action === 'submit' || command.action === 'feedback' || command.action === 'save')
    return {
      ...command,
      schema: {
        ...command.schema,
        properties: { ...command.schema.properties, text: longText(command.action === 'save' ? 0 : 1) },
      },
    };
  return command;
});
export const requestSchema35 = wire('1.35.0', latestCatalogue);
export const ipcSchema35 = local(latestCatalogue);
// WB 1.37 keeps the size of each read bounded. Ordinals belong to the
// original run, even if the client is showing just one member's tools.
export const workerPageSize = 256;
export const tracePageSize = 64;
const step37 = { session, run, ordinal: pos };
export const workerStepSchema37 = workerStepView(step37, 65536, 65536);
export const workerThreadSchema37 = {
  ...workerThreadSchema36,
  properties: {
    ...workerThreadSchema36.properties,
    page: record({ offset: nat, calls: nat, operations: nat }),
  },
};
export const toolTraceSchema37 = {
  ...toolTraceSchema,
  properties: {
    ...toolTraceSchema.properties,
    operations: list(record({ ordinal: pos, result: yes, stop: yes }), tracePageSize),
    page: record({ offset: nat, total: pos }),
  },
};
export const catalogue37 = catalogue36.map((command) => {
  const { action, schema } = command;
  if (action === 'workerStep')
    return { ...command, schema: record({ action: { const: action }, ...step37 }) };
  if (action !== 'workerThread' && action !== 'toolTrace') return command;
  const offset = { ...nat, multipleOf: action === 'workerThread' ? workerPageSize : tracePageSize };
  return { ...command, schema: { ...schema, properties: { ...schema.properties, offset } } };
});
// WB 1.38 increases the candidate manifest only. IPC still accepts observed
// indices, and ordinal paging, per-file limits and earlier wires are unchanged.
const workerManifest = (limit: number) => ({
  ...workerThreadSchema37,
  properties: {
    ...workerThreadSchema37.properties,
    files: list(file, limit),
  },
});
const manifestCatalogue = (limit: number) =>
  catalogue37.map((command) =>
    command.action === 'configureBuild'
      ? {
          ...command,
          schema: {
            ...command.schema,
            properties: {
              ...command.schema.properties,
              files: list(nat, limit, 1),
              writable: list(nat, limit, 1),
            },
          },
        }
      : command,
  );
const previousLimit = 1024;
export const readinessSchema38 = readinessView(previousLimit);
export const buildOptionsSchema38 = buildOptionsView(previousLimit);
export const developmentTeamSchema38 = developmentTeamView(maxTeamSize, previousLimit);
export const turnPreviewSchema38 = turnPreviewView(previousLimit);
export const workerThreadSchema38 = workerManifest(previousLimit);
export const catalogue38 = manifestCatalogue(previousLimit);

// WB 1.39. Use the same limits in the compiled settings panel and the host.
// WB 1.39–1.53 keep the original candidate limit in their frozen schemas.
// Newer hosts may use the extended capacity after capability negotiation.
export const candidateFileLimit = 16384;
export const candidateLimits = {
  files: candidateFileLimit,
  fileBytes: 64 * 1024 * 1024,
  bytes: 512 * 1024 * 1024,
} as const;
export const extendedCandidateFileLimit = 65536;
export const extendedCandidateLimits = {
  files: extendedCandidateFileLimit,
  fileBytes: 256 * 1024 * 1024,
  bytes: 2 * 1024 * 1024 * 1024,
} as const;
export const readinessSchema39 = readinessView(candidateFileLimit);
const duration39 = choice('hour', 'day', 'week', 'hourTask');
export const buildOptionsSchema39 = record(
  { ...buildOptionsView(candidateFileLimit).properties, duration: duration39 },
  ['duration'],
);
// WB 1.42 exposes the native Windows PowerShell engine separately from the
// optional WSL2 bridge. Older pinned wires keep their original platform enum.
const buildOptionsView42 = (count: number) => {
  const view = buildOptionsView(count);
  return {
    ...view,
    properties: {
      ...view.properties,
      platform: choice('linux', 'vz', 'wsl2', 'windows', 'other'),
    },
  };
};
export const buildOptionsSchema42 = record(
  { ...buildOptionsView42(candidateFileLimit).properties, duration: duration39 },
  ['duration'],
);
export const developmentTeamSchema39 = developmentTeamView(maxTeamSize, candidateFileLimit);
export const turnPreviewSchema39 = turnPreviewView(candidateFileLimit);
// WB 1.43 distinguishes an incompatible Work mode from a broken environment.
export const turnPreviewSchema43 = turnPreviewView(candidateFileLimit, ['superRequired']);
export const workerThreadSchema39 = workerManifest(candidateFileLimit);
export const catalogue39 = manifestCatalogue(candidateFileLimit).map((command) => {
  const fields = command.schema.properties;
  if (command.action === 'configureBuild')
    return { ...command, schema: record({ ...fields, duration: duration39 }) };
  if (command.action === 'review')
    return {
      ...command,
      schema: record({ ...fields, paged: yes, part: record({ change: nat, page: nat, digest }) }, [
        'paged',
        'part',
      ]),
    };
  return command;
});

// WB 1.54 negotiates the expanded large-project envelope. Older wires keep
// their frozen 1.39–1.53 candidate limits so an older client cannot silently
// receive a manifest it cannot validate.
export const readinessSchema54 = readinessView(extendedCandidateFileLimit);
export const buildOptionsSchema54 = record(
  {
    ...buildOptionsView42(extendedCandidateFileLimit).properties,
    files: list(nat, extendedCandidateFileLimit),
    writable: list(nat, extendedCandidateFileLimit),
    duration: duration39,
    terminal: yes,
  },
  ['duration', 'terminal'],
);
export const developmentTeamSchema54 = developmentTeamView(maxTeamSize, extendedCandidateFileLimit, true);
export const turnPreviewSchema54 = turnPreviewView(extendedCandidateFileLimit, ['superRequired']);
// WB08 directory keys identify a presentation row only. The project host
// resolves immutable sources and permissions independently for every read.
const directoryPage = {
  project: id,
  trust: pos,
  generation: pos,
  cursor: nat,
  total: nat,
  next: nullable(pos),
};
const lifetime = choice('long', 'short');
function directorySchema(activity: boolean) {
  const fields = activity ? { running: yes } : {};
  return record({
    ...directoryPage,
    revision: nat,
    sessions: list(
      record(
        {
          ...current.properties,
          family: choice('super', 'direct', 'new'),
          pinned: yes,
          collapsed: yes,
          merged: yes,
          ...fields,
        },
        ['parent', 'running'],
      ),
      128,
    ),
    workers: list(
      record(
        {
          id: digest,
          session,
          run,
          role: choice('developer', 'reviewer'),
          workerId: id,
          title: text(128),
          group: nullable(session),
          linked: nullable(session),
          recycled: yes,
          lifetime,
          ...fields,
        },
        ['workerId', 'running'],
      ),
      128,
    ),
  });
}
export const sessionDirectorySchema40 = directorySchema(false);
export const sessionDirectorySchema = directorySchema(true);
export const mergedHistorySchema = record({
  ...directoryPage,
  session,
  items: list(
    record({
      session,
      run,
      at: amount,
      role: choice('user', 'assistant'),
      text: longText(),
      state: turn.properties['state'],
    }),
    16,
  ),
});
const update = {
  oneOf: [
    record({ kind: { const: 'order' }, session, before: nullable(session) }),
    record({ kind: { const: 'group' }, worker: digest, group: nullable(session), before: nullable(digest) }),
    record({ kind: { const: 'collapse' }, session, collapsed: yes }),
    record({ kind: { const: 'recycle' }, worker: digest, recycled: yes }),
    record({ kind: { const: 'lifetime' }, worker: digest, lifetime }),
  ],
};
const command40 = (action: string, fields: Shape, write = false) => ({
  action,
  protocol: 'WB08',
  write,
  schema: record({ action: { const: action }, ...(write ? { key: uuid } : {}), ...fields }),
});
export const catalogue40 = [
  ...catalogue39,
  command40('sessionDirectory', { after, watermark: nat }),
  command40('organizeSessions', { revision: nat, update }, true),
  command40(
    'mergeSessions',
    { session, revision, other: session, otherRevision: revision, title: text(120) },
    true,
  ),
  command40('mergedHistory', { session, after, watermark: nat }),
];
export const catalogue41 = catalogue40.map((command) =>
  command.action === 'sessionDirectory'
    ? {
        ...command,
        schema: record({ ...command.schema.properties, includeActivity: { const: true } }, [
          'includeActivity',
        ]),
      }
    : command,
);
// WB 1.44 adds the external-delegation event registry. The registry is a
// presentation and intent surface only. Provider authentication, source
// ownership, subscriptions and delivery are still checked by the product
// host against the project grant and Journal.
const externalAdapter = choice('github', 'hmac', 'qq', 'feishu', 'agent', 'custom', 'url');
const externalAdapter48 = choice(...externalAdapter.enum, 'gitee');
const externalCategory = choice('community', 'chat', 'website', 'agent');
const externalDelivery = choice('received', 'delivered', 'failed', 'partial');
const externalState = choice('active', 'paused');
const externalSlug = { type: 'string', pattern: '^[a-z][a-z0-9_.-]{0,63}$' };
const externalFields = {
  name: text(120),
  kind: externalSlug,
  source: externalSlug,
  adapter: externalAdapter,
  path: {
    type: 'string',
    maxLength: 240,
    pattern: '^/[A-Za-z0-9_-][A-Za-z0-9._~-]*(/[A-Za-z0-9_-][A-Za-z0-9._~-]*)*$',
  },
  description: text(512, 0),
  state: externalState,
  schedule: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$|^every:[1-9][0-9]{0,4}$' },
  worker: id,
  task: text(4096),
  url: text(2048),
};
const optionalExternal = ['schedule', 'worker', 'task', 'url'];
const externalScope = { project: id, trust: pos, generation: pos };
const executionState = choice(
  'queued',
  'approval',
  'paused',
  'running',
  'completed',
  'cancelled',
  'failed',
  'review',
);
const externalTaskOperation = choice('review', 'test', 'merge-plan');
const registryView = (expanded: boolean) =>
  record({
    ...externalScope,
    sources: list(
      record(
        {
          ...externalFields,
          ...(expanded && { adapter: externalAdapter48, category: externalCategory }),
          id,
          revision,
          secretConfigured: yes,
          endpoint: text(320),
          producer: session,
          lastRun: run,
          lastState: executionState,
          issue: text(64),
          nextAt: until,
        },
        [...optionalExternal, 'endpoint', 'producer', 'lastRun', 'lastState', 'issue', 'nextAt'],
      ),
      4096,
    ),
    subscriptions: list(record({ id, source: id, session, revision, worker: id }, ['worker']), 16384),
  });
export const externalRegistrySchema = registryView(false);
export const externalRegistrySchema48 = registryView(true);
const communityType = choice(
  'issue',
  'pull_request',
  'issue_comment',
  'pull_request_comment',
  'review',
  'check',
);
const repositoryName = {
  ...text(192),
  pattern: '^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$',
};
const commitHash = { type: 'string', pattern: '^(?:[a-f0-9]{40}|[a-f0-9]{64})$' };
const communityDetails = {
  number: { ...text(64), pattern: '^[a-zA-Z0-9_-]+$' },
  action: text(64),
  sender: text(128),
  status: text(48),
  head: text(256),
  base: text(256),
  headRepository: repositoryName,
  sha: commitHash,
  baseSha: commitHash,
  mergeSha: commitHash,
  merged: yes,
  draft: yes,
  review: text(48),
  reviewSha: commitHash,
  check: text(160),
  conclusion: text(48),
};
// This describes the repository provider's claims. It never carries a URL,
// an executable action or a local test or merge receipt.
export const communitySchema = record(
  { type: communityType, repository: repositoryName, ...communityDetails },
  Object.keys(communityDetails),
);
const eventHistoryView = (expanded: boolean, community = false, tasks = false) =>
  record({
    ...externalScope,
    cursor: nat,
    items: list(
      record(
        {
          id,
          source: id,
          name: text(120),
          description: text(512, 0),
          kind: externalSlug,
          provider: externalSlug,
          deliveryId: text(256),
          receivedAt: num(0, Number.MAX_SAFE_INTEGER),
          content: longText(1),
          state: externalDelivery,
          ...(expanded && { category: externalCategory }),
          ...(community && { community: communitySchema }),
          truncated: yes,
          producer: run,
          targets: list(
            record({ session, worker: id, run, state: executionState, reason: text(128) }, [
              'worker',
              'run',
              'state',
              'reason',
            ]),
            16384,
          ),
          ...(tasks && {
            actions: list(
              record(
                {
                  id: run,
                  session,
                  worker: id,
                  operation: externalTaskOperation,
                  requestedAt: num(0, Number.MAX_SAFE_INTEGER),
                  state: executionState,
                },
                ['worker'],
              ),
              256,
            ),
          }),
        },
        [...(community ? ['community'] : []), ...(tasks ? ['actions'] : []), 'producer'],
      ),
      16,
    ),
    next: { anyOf: [pos, { type: 'null' }] },
  });
export const externalHistorySchema = eventHistoryView(false);
export const externalHistorySchema48 = eventHistoryView(true);
export const externalHistorySchema50 = eventHistoryView(true, true);
export const externalHistorySchema51 = eventHistoryView(true, true, true);
export const externalReceiptSchema = record({ id, revision, duplicate: yes }, ['duplicate']);
const externalCommand = (action: string, fields: Shape = {}, write = false, optional: string[] = []) => ({
  protocol: 'WB20',
  action,
  write,
  schema: record({ action: { const: action }, ...(write ? { key: uuid } : {}), ...fields }, optional),
});
const externalCommands = [
  externalCommand('externalSources'),
  externalCommand('externalEvents', { after }),
  externalCommand(
    'externalSourceSave',
    { id, revision, ...externalFields, secret: { type: 'string', pattern: '^[A-Za-z0-9_./+=:-]{16,512}$' } },
    true,
    ['id', 'revision', 'state', 'secret', ...optionalExternal],
  ),
  externalCommand('externalSourceChange', { id, revision, state: choice('pause', 'resume', 'delete') }, true),
  externalCommand('externalSubscribe', { source: id, session, revision: nat }, true),
  externalCommand('externalUnsubscribe', { source: id, session, revision }, true),
  externalCommand('externalRun', { id, revision }, true),
];
export const catalogue44 = [
  ...catalogue41.map((command) =>
    command.action === 'submit'
      ? {
          ...command,
          schema: {
            ...command.schema,
            properties: { ...command.schema.properties, externalAccess: { const: true } },
          },
        }
      : command,
  ),
  ...externalCommands,
];
// WB 1.45 permits an explicit Windows engine selection on the native
// channel. A manual terminal opt-in never changes the approved file scope.
export const buildOptionsSchema45 = record({ ...buildOptionsSchema42.properties, terminal: yes }, [
  'duration',
  'terminal',
]);
export const currentCatalogue = catalogue44.map((command) => {
  const fields = command.schema.properties;
  if (command.action === 'chooseEngine')
    return { ...command, schema: record({ ...fields, target: choice('windows', 'wsl2') }, ['target']) };
  if (command.action === 'buildOptions')
    return {
      ...command,
      schema: record({ ...fields, includeTerminal: { const: true } }, ['includeTerminal']),
    };
  if (command.action === 'configureBuild')
    return { ...command, schema: record({ ...fields, terminal: { const: true } }, ['terminal']) };
  return command;
});
// WB 1.47 makes cumulative project allowances explicitly unbounded when the
// user enters zero. Older wire versions retain their positive-only schema so
// an older client never receives a value it cannot validate.
const unlimitedModelTerms = {
  revision,
  provider: providerId,
  model: modelName,
  tokens: num(0, 1000000000),
  rate: pos,
  cost: num(0, 1000000000),
};
export const modelBindingSchema47 = record({ ...unlimitedModelTerms, project: id, endpoint: text(4096) });
export const modelScopeSchema47 = {
  ...currentScope,
  properties: {
    ...currentScope.properties,
    model: nullable(
      record({
        ...unlimitedModelTerms,
        origin: { type: 'string', pattern: '^(https://[a-z0-9.-]+|http://127[.]0[.]0[.]1:[0-9]{1,5})$' },
      }),
    ),
  },
};
const unlimitedBudgetFields = {
  revision,
  tokens: num(0, 1000000000),
  cost: num(0, 1000000000),
  rate: num(1, 1000000000),
  previous: record({ tokens: num(0, 1000000000), cost: num(0, 1000000000), rate: pos }),
};
export const catalogue47 = currentCatalogue.map((command) =>
  command.action === 'setBudget'
    ? {
        ...command,
        schema: record({ action: { const: 'setBudget' }, key: uuid, ...unlimitedBudgetFields }),
      }
    : command,
);
// Filter before pagination. A non-null cursor can follow an empty scan
// interval, even when no matching events have reached the first page yet.
const eventFilter = {
  query: text(256),
  category: externalCategory,
  source: id,
  recipient: id,
  state: externalDelivery,
  progress: executionState,
  since: amount,
};
export const catalogue48 = catalogue47.map((command) => {
  if (command.action === 'externalEvents')
    return externalCommand(
      'externalEvents',
      { after, filter: record(eventFilter, Object.keys(eventFilter)) },
      false,
      ['filter'],
    );
  if (command.action === 'externalSourceSave')
    return {
      ...command,
      schema: { ...command.schema, properties: { ...command.schema.properties, adapter: externalAdapter48 } },
    };
  return command;
});
// WB 1.46 distinguishes terminal requests from the file used for routing.
// Keep the step identity and all request schemas unchanged.
export const workerThreadSchema46 = {
  ...workerThreadSchema39,
  properties: {
    ...workerThreadSchema39.properties,
    calls: workerCalls(workerPageSize, true),
  },
};
export const workerThreadSchema54 = {
  ...workerThreadSchema46,
  properties: {
    ...workerThreadSchema46.properties,
    files: list(file, extendedCandidateFileLimit),
  },
};
// WB 1.49. The order is the complete optimistic concurrency check, including
// off-screen messages. Only preview text may shrink to fit a history frame.
export const pendingRunLimit = 1024;
export const threadPageSchema49 = {
  ...threadPageSchema36,
  properties: {
    ...threadPageSchema36.properties,
    queue: list(
      record({ ...queueRow, truncated: { const: true } }, ['workerId', 'truncated']),
      pendingRunLimit,
    ),
  },
};
export const catalogue49 = catalogue48.map((command) =>
  command.action === 'moveMessage'
    ? {
        ...command,
        schema: {
          ...command.schema,
          properties: {
            ...command.schema.properties,
            order: list(record({ id, revision }), pendingRunLimit, 1),
          },
        },
      }
    : command,
);
export const eventTopics = Object.freeze([...communityType.enum, 'merged']);
const filter50 = { ...eventFilter, topic: choice(...eventTopics) };
export const eventFilterSchema = record(filter50, Object.keys(filter50));
// Consumers get a detached copy. Model tool descriptions must not be
// able to change a frozen WB catalogue or its validator.
export function externalSearchFields() {
  return structuredClone({ events: filter50, sourceState: externalState });
}
export const catalogue50 = catalogue49.map((command) =>
  command.action === 'externalEvents'
    ? externalCommand('externalEvents', { after, filter: eventFilterSchema }, false, ['filter'])
    : command,
);
// WB 1.51 adds a controlled action surface for community events. The action
// starts a new build task in the selected subscribed conversation. It never
// merges, publishes or writes back. Approval remains per inspection or test.
export const catalogue51 = [
  ...catalogue50,
  externalCommand(
    'externalTask',
    {
      event: id,
      session,
      worker: id,
      operation: externalTaskOperation,
    },
    true,
    ['worker'],
  ),
];
// WB 1.52 adds an optional, read-only link to the immediate next assignment.
export const developmentTeamSchema52 = developmentTeamView(maxTeamSize, candidateFileLimit, true);
// WB 1.53 links a managed notification to exactly one archived event.
// An event ID is a read locator, never a query term or a task request.
export const threadPageSchema53 = {
  ...threadPageSchema49,
  properties: {
    ...threadPageSchema49.properties,
    items: {
      ...threadPageSchema49.properties.items,
      items: {
        ...longTurn,
        properties: {
          ...longTurn.properties,
          externalEvent: record({
            id: digest,
            name: externalFields.name,
            kind: externalSlug,
            preview: text(141, 0),
          }),
        },
      },
    },
  },
};
const readEvents = externalCommand(
  'externalEvents',
  { after, filter: eventFilterSchema, event: digest },
  false,
  ['filter', 'event'],
);
export const catalogue53 = catalogue51.map((command) =>
  command.action === 'externalEvents'
    ? {
        ...readEvents,
        schema: {
          ...readEvents.schema,
          dependentSchemas: { event: { properties: { after: { const: 0 }, filter: false } } },
        },
      }
    : command,
);
export const catalogue54 = catalogue53.map((command) => {
  if (command.action !== 'configureBuild') return command;
  const fields = command.schema.properties;
  return {
    ...command,
    schema: record(
      {
        ...fields,
        files: list(nat, extendedCandidateFileLimit, 1),
        writable: list(nat, extendedCandidateFileLimit, 1),
      },
      Object.keys(fields).filter((field) => !command.schema.required.includes(field)),
    ),
  };
});
// Each public wire version has a pinned command catalogue. Only these exact
// keys can be negotiated, accepted or used for capability checks.
export const latestWebVersion = '1.54.0';
export const protocolCatalogues = Object.freeze({
  '1.0.0': original,
  '1.1.0': second,
  '1.2.0': third,
  '1.3.0': fourth,
  '1.4.0': fifth,
  '1.5.0': sixth,
  '1.6.0': seventh,
  '1.7.0': eighth,
  '1.8.0': ninth,
  '1.9.0': tenth,
  '1.10.0': eleventh,
  '1.11.0': twelfth,
  '1.12.0': thirteenth,
  '1.13.0': fourteenth,
  '1.14.0': fifteenth,
  '1.15.0': sixteenth,
  '1.16.0': seventeenth,
  '1.17.0': eighteenth,
  '1.18.0': nineteenth,
  '1.19.0': twentieth,
  '1.20.0': twentyFirst,
  '1.21.0': twentySecond,
  '1.22.0': twentyThird,
  '1.23.0': twentyFourth,
  '1.24.0': twentyFifth,
  '1.25.0': twentySixth,
  '1.26.0': twentySeventh,
  '1.27.0': twentyEighth,
  '1.28.0': twentyNinth,
  '1.29.0': thirtieth,
  '1.30.0': thirtyFirst,
  '1.31.0': thirtySecond,
  '1.32.0': thirtyThird,
  '1.33.0': thirtyFourth,
  '1.34.0': catalogue,
  '1.35.0': latestCatalogue,
  '1.36.0': catalogue36,
  '1.37.0': catalogue37,
  '1.38.0': catalogue38,
  '1.39.0': catalogue39,
  '1.40.0': catalogue40,
  '1.41.0': catalogue41,
  '1.42.0': catalogue41,
  '1.43.0': catalogue41,
  '1.44.0': catalogue44,
  '1.45.0': currentCatalogue,
  '1.46.0': currentCatalogue,
  '1.47.0': catalogue47,
  '1.48.0': catalogue48,
  '1.49.0': catalogue49,
  '1.50.0': catalogue50,
  '1.51.0': catalogue51,
  '1.52.0': catalogue51,
  '1.53.0': catalogue53,
  [latestWebVersion]: catalogue54,
});
export const requestSchema = wire(latestWebVersion, catalogue54);
export const ipcSchema = local(catalogue54);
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
