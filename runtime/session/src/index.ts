import {
  journalLimitBytes,
  type RunInputs,
  inputProjection,
  discardInput,
} from '@omnioperator/rt-contracts/inputs-v1';
import {
  type Journal,
  type RunRecord,
  type AgentConfig,
  type Input,
  type RuntimeEvent,
  type Session,
  type Store,
  type RunState,
  type FaultCode,
  type Assignment,
  ensure,
  check,
  validate,
  transition,
  terminal,
  hash,
} from '@omnioperator/rt-contracts';

export function fresh(session: Session, binding: string, assignment?: Assignment): Journal {
  return {
    session: validate('rt03', session),
    binding,
    seq: 0,
    inputs: [],
    runs: [],
    history: [],
    audit: [],
    checkpoints: [],
    ...(assignment ? { assignment: validate('rt14', assignment) } : {}),
  };
}
export function get(data: Journal, id: string) {
  const run = data.runs.find((r) => r.view.id === id);
  ensure(run, 'NOT_FOUND');
  return run;
}
export const head = (d: Journal) => d.runs.find((r) => !terminal(r.view.state));
export function move(r: RunRecord, to: RunState, reason?: FaultCode) {
  if (r.view.state !== to) r.view = transition(r.view, to);
  if (reason) r.view.reason = reason;
  else delete r.view.reason;
}
export function enqueue(data: Journal, input: Input, cfg: AgentConfig, at: number, fullText?: string) {
  check('Input', input);
  if (fullText !== undefined) {
    const { value, prefix } = inputProjection(fullText);
    ensure(value === fullText && prefix === input.text && value !== prefix, 'DENIED');
  }
  const prior = data.inputs.find((i) => i.key === input.key);
  if (prior) {
    const priorLong = (get(data, prior.runId) as RunInputs).longInputsV1?.find(
      (entry) => entry.key === prior.key,
    );
    ensure(
      prior.kind === input.kind &&
        prior.text === input.text &&
        (fullText === undefined ? !priorLong : !!priorLong && priorLong.digest === hash(fullText)) &&
        (prior.kind === 'turn' || prior.runId === input.runId),
      'CONFLICT',
    );
    return prior.runId;
  }
  // Retain turn tombstones even when the user has cleared the message bodies.
  ensure(!data.runs.some((r) => r.view.turnId === input.key), 'CONFLICT');
  // Queue length is intentionally unbounded. The serialized journal byte
  // budget is the only persistence boundary, so long-running sessions can
  // retain an arbitrary number of small user messages without a hidden count
  // limit.
  ensure(input.state === 'queued');
  const priorInputCount = data.inputs.length;
  const priorRunCount = data.runs.length;
  if (input.kind === 'steer') {
    const r = get(data, input.runId);
    ensure(head(data) === r && !r.cancel && !terminal(r.view.state), 'CONFLICT');
  } else {
    ensure(!data.runs.some((r) => r.view.id === input.runId), 'CONFLICT');
    // A queued turn must not spend its run budget while an earlier turn is
    // still executing. The run deadline starts when `begin` claims the turn.
    // Keep an assignment deadline, when one exists, as the outer bound.
    const deadline = data.assignment?.deadline ?? Number.MAX_SAFE_INTEGER;
    ensure(deadline > at, 'TIMEOUT');
    data.runs.push({
      view: validate('rt05', {
        id: input.runId,
        turnId: input.key,
        sessionId: data.session.id,
        state: 'queued',
        step: 0,
        revision: 0,
      }),
      limits: structuredClone(cfg.limits),
      price: { ...cfg.price },
      deadline,
      stepDeadline: 0,
      attempts: [],
      charges: [],
      intents: [],
      repeats: 0,
      pause: false,
      cancel: false,
    });
  }
  data.inputs.push({ ...input });
  if (fullText !== undefined) {
    const run: RunInputs = get(data, input.runId);
    run.longInputsV1 ??= [];
    run.longInputsV1.push({
      key: input.key,
      kind: input.kind,
      digest: hash(fullText),
      text: fullText,
    });
  }
  if (new TextEncoder().encode(JSON.stringify(data)).byteLength > journalLimitBytes) {
    data.inputs.length = priorInputCount;
    data.runs.length = priorRunCount;
    if (fullText !== undefined) {
      const run = data.runs.find((r) => r.view.id === input.runId) as RunInputs | undefined;
      if (run?.longInputsV1?.at(-1)?.key === input.key) run.longInputsV1.pop();
      if (run?.longInputsV1 && !run.longInputsV1.length) delete run.longInputsV1;
    }
    ensure(false, 'LIMIT');
  }
  return input.runId;
}
export function claim(data: Journal, r: RunRecord) {
  ensure(head(data) === r && !r.pending && !r.cancel, 'CONFLICT');
  const entries = (r as RunInputs).longInputsV1;
  for (const i of data.inputs) {
    if (i.runId !== r.view.id || i.state !== 'queued') continue;
    i.state = 'claimed';
    const long = entries?.find((entry) => entry.key === i.key);
    ensure(!long || (long.kind === i.kind && long.text !== undefined), 'CORRUPT');
    const text = long?.text ?? i.text;
    data.history.push({ runId: i.runId, message: { role: 'user', content: text } });
    if (long) delete long.text;
  }
}
export function discard(data: Journal, r: RunRecord) {
  for (const i of data.inputs) discardInput(i, r);
}
export function cleanInput(text: string) {
  ensure(typeof text === 'string' && text.length <= 32768);
  const { value, prefix } = inputProjection(text);
  ensure(value === prefix);
  return value;
}
export type Emit = (id: string, kind: RuntimeEvent['kind']) => void;
/** Mutation scopes are synchronous. No callback retains the storage copy. */
export class Book {
  readonly #store: Store;
  readonly #generation: number;
  readonly #now: () => number;
  readonly #notify: () => void;
  readonly id: string;
  constructor(store: Store, session: Session, now: () => number, notify: () => void) {
    this.#store = store;
    this.#generation = session.generation;
    this.id = session.id;
    this.#now = now;
    this.#notify = notify;
  }
  read() {
    const data = this.#store.read(this.id);
    ensure(data && data.session.generation === this.#generation, 'CONFLICT');
    return data;
  }
  change<T>(fn: (d: Journal, emit: Emit) => T): T {
    const d = this.read(),
      revision = d.session.revision,
      events: RuntimeEvent[] = [];
    const result = fn(d, (runId, kind) => {
      const { state, step } = get(d, runId).view;
      events.push(
        validate('rt11', { seq: ++d.seq, sessionId: this.id, runId, kind, at: this.#now(), state, step }),
      );
    });
    ensure(!(result instanceof Promise), 'CONFLICT');
    if (events.length) {
      d.session.revision++;
      this.#store.commit(d, revision, events);
      this.#notify();
    }
    return result;
  }
}

/** Keep metering, stable operation keys and receipt facts, remove all conversation content. */
export function clearSession(book: Book) {
  book.change((d, emit) => {
    ensure(
      !head(d) && d.runs.every((r) => !r.pending && r.intents.every((i) => i.state === 'settled')),
      'CONFLICT',
    );
    const last = d.runs.at(-1);
    if (!last) return;
    d.history = [];
    d.inputs = [];
    d.checkpoints = [];
    delete d.summary;
    if (d.assignment) {
      d.assignment.objective = '[cleared]';
      d.assignment.acceptanceCriteria = '[cleared]';
      d.assignment.inputReferences = [];
    }
    for (const r of d.runs) {
      delete (r as RunInputs).longInputsV1;
      delete r.view.answer;
      if (r.intents.length) {
        Object.assign(r, { clearedArgumentsV1: true });
        for (const t of r.intents) t.call.arguments = '{}';
      }
    }
    emit(last.view.id, 'clear');
  });
}
