import type {
  AgentDefinition,
  Assignment,
  Audit,
  Charge,
  Checkpoint,
  Frame,
  Input,
  Limits,
  Message,
  ModelAttempt,
  ModelRequest,
  Price,
  RunView,
  RuntimeEvent,
  Session,
  Summary,
  ToolIntent,
  ToolResult,
  Usage,
} from './generated.js';

export interface Clock {
  now(): number;
  after(ms: number, fn: () => void): () => void;
}
export interface ModelSource {
  readonly model: string;
  stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<Frame>;
}
export interface Decision {
  message: Message;
  usage?: Usage;
}
export interface Operation {
  state: 'waiting' | 'review' | 'settled';
  operationId?: string;
  result?: ToolResult;
}
/** A host-bound capability, with no method for supplying credentials or approval. */
export interface ToolPort {
  submit(key: string, callId: string, args: Readonly<Record<string, unknown>>): Promise<Operation>;
  inspect(key: string, callId: string, cancel: boolean): Promise<Operation>;
}
export interface RunRecord {
  view: RunView;
  limits: Limits;
  price: Price;
  deadline: number;
  stepDeadline: number;
  attempts: ModelAttempt[];
  charges: Charge[];
  intents: ToolIntent[];
  pending?: Message;
  lastBatch?: string;
  repeats: number;
  pause: boolean;
  cancel: boolean;
}
export interface HistoryEntry {
  runId: string;
  message: Message;
}
/** Transaction projection. Consumers never receive a reference to the live projection. */
export interface Journal {
  session: Session;
  binding: string;
  seq: number;
  inputs: Input[];
  runs: RunRecord[];
  history: HistoryEntry[];
  audit: Audit[];
  checkpoints: Checkpoint[];
  summary?: Summary;
  assignment?: Assignment;
}
export interface Store {
  list(): Session[];
  read(id: string): Journal | undefined;
  create(data: Journal): void;
  commit(data: Journal, expectedRevision: number, events: RuntimeEvent[]): void;
  events(id: string, after: number, limit: number): RuntimeEvent[];
  close(): void;
}
export interface AgentConfig {
  definition: AgentDefinition;
  limits: Limits;
  price: Price;
  /**
   * Require a decision to settle this tool before a worker can finish its turn.
   * This is an execution policy supplied by the host, not model content.
   * A bounded reminder is recorded in the private runtime history when the
   * model returns prose first, so the worker gets one opportunity to act.
   */
  requireToolUse?: boolean;
  requiredTool?: string;
}
