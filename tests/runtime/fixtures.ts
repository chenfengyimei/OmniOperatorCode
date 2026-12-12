import type {
  RecordsByProtocol,
  ModelSource,
  Frame,
  ModelRequest,
  ToolPort,
  Operation,
} from '@omnioperator/rt-contracts';
export const limits = {
  window: 8192,
  output: 512,
  tokens: 100000,
  costMicros: 1000000,
  runMs: 60000,
  requestMs: 10000,
  stepMs: 30000,
  steps: 32,
  tools: 64,
  batch: 8,
  parallel: 4,
  retries: 2,
  retryMs: 3000,
};
export const price = { revision: 1, input: 100, cached: 10, output: 200 };
export const owner = { spaceId: 'local', principalId: 'alice' };
export const definition = {
  id: 'test',
  revision: 1,
  model: 'fixture',
  system: 'Follow policy.',
  tools: [] as string[],
};
export const session = { id: 'session', agentId: 'agent', revision: 0, generation: 1, owner };
export const tool = {
  name: 'read',
  description: 'Check',
  parameters: JSON.stringify({ type: 'object', properties: {}, additionalProperties: false }),
};
export const assignment = {
  assignmentId: 'assign',
  agentDefinitionId: 'test',
  objective: 'check',
  inputReferences: [],
  workspaceBinding: 'workspace',
  allowedCapabilities: [],
  modelBinding: 'fixture',
  budget: limits,
  deadline: 60000,
  acceptanceCriteria: 'ok',
  outputContract: 'text' as const,
};
export const run = {
  id: 'run',
  sessionId: 'session',
  turnId: 'turn',
  state: 'queued' as const,
  step: 0,
  revision: 0,
};
export const event = {
  seq: 1,
  sessionId: 'session',
  runId: 'run',
  at: 1,
  kind: 'input' as const,
  state: 'queued' as const,
  step: 0,
};
export const message = { role: 'user' as const, content: 'hello' };
export const request = { model: 'fixture', messages: [message], tools: [tool], maxTokens: 256 };
export const fixtures: RecordsByProtocol = {
  rt01: owner,
  rt02: definition,
  rt03: session,
  rt04: message,
  rt05: run,
  rt06: request,
  rt07: { kind: 'done' },
  rt08: tool,
  rt09: { from: 0, to: 1, digest: '0'.repeat(64), version: 1, model: 'fixture', text: 'summary' },
  rt10: limits,
  rt11: event,
  rt12: { session, seq: 1, version: 1, fingerprint: '1'.repeat(64) },
  rt13: { id: 'check', runId: 'run', seq: 1, step: 1, generation: 1, count: 1, digest: 'a'.repeat(64) },
  rt14: assignment,
  rt15: { runId: 'run', at: 1, step: 1, kind: 'tool' },
};
export const usage = { input: 8, output: 4, cached: 2, reasoning: 1 };
export function answer(text = 'ok'): Frame[] {
  return [
    { kind: 'text', text },
    { kind: 'end', finish: 'stop' },
    { kind: 'usage', usage },
    { kind: 'done' },
  ];
}
export function calls(...names: string[]): Frame[] {
  return [
    ...names.map((name, index) => ({ kind: 'call' as const, index, id: 'c' + index, name, arguments: '{}' })),
    { kind: 'end', finish: 'tool_calls' },
    { kind: 'usage', usage },
    { kind: 'done' },
  ];
}
export function mock(
  respond: (req: ModelRequest, signal: AbortSignal) => Frame[] | Promise<Frame[]> = () => answer(),
): ModelSource {
  return {
    model: 'fixture',
    async *stream(req, signal) {
      yield* await respond(req, signal);
    },
  };
}
export const settled = (callId: string): Operation => ({
  operationId: 'op',
  state: 'settled',
  result: { callId, status: 'ok', effect: 'none' },
});
export const port: ToolPort = {
  async submit(_, id) {
    return settled(id);
  },
  async inspect(_, id) {
    return settled(id);
  },
};
