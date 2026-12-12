import type {
  AgentInstance,
  Checkpoint,
  RunView,
  RuntimeEvent,
  ToolResult,
} from '@omnioperator/rt-contracts';
export type { RunView, RuntimeEvent, Checkpoint, ToolResult };
export interface RunStatus extends RunView {
  usage: { tokens: number; costMicros: number; unknown: boolean };
  operations: { key: string; operationId?: string; state: string; result?: ToolResult }[];
}
export type Delivery = { event: RuntimeEvent } | { delta: { runId: string; text: string } };
export interface SessionClient {
  readonly id: string;
  submit(text: string, key?: string): string;
  steer(runId: string, text: string, key?: string): void;
  getRun(runId: string): RunStatus;
  subscribe(
    listener: (event: Delivery) => void | Promise<void>,
    after?: number,
    onError?: () => void,
  ): () => void;
  pause(runId: string): void;
  resume(runId: string): void;
  cancel(runId: string): void;
  checkpoint(runId: string): Checkpoint;
  inspect(runId: string): Promise<RunStatus>;
  clearSession(): void;
  close(): Promise<void>;
}
export interface AgentClient {
  view(): AgentInstance;
  openSession(sessionId?: string): SessionClient;
  close(): Promise<void>;
}
/** Narrow by explicit method forwarding. Do not expose the host through object spreads. */
export function bindSession(p: SessionClient): SessionClient {
  const client: SessionClient = {
    id: p.id,
    submit: (text, key) => p.submit(text, key),
    steer: (id, text, key) => p.steer(id, text, key),
    getRun: (id) => p.getRun(id),
    subscribe: (fn, after, error) => p.subscribe(fn, after, error),
    pause: (id) => p.pause(id),
    resume: (id) => p.resume(id),
    cancel: (id) => p.cancel(id),
    checkpoint: (id) => p.checkpoint(id),
    inspect: (id) => p.inspect(id),
    clearSession: () => p.clearSession(),
    close: () => p.close(),
  };
  return Object.freeze(client);
}
