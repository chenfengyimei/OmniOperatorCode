import { schemas, type Code, type Fault, type Id } from './generated.js';

export type Result<T> = { ok: true; value: T } | { ok: false; error: Fault };
export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const validId = new RegExp(schemas.p01.$defs.Id.pattern);

export function mapFault(
  cause: unknown,
  context: { traceId: Id; readableOperationId?: Id; uncertain?: boolean },
): Fault {
  const code = context.uncertain
    ? 'UNKNOWN'
    : typeof cause === 'string' && schemas.p02.$defs.Code.enum.includes(cause)
      ? (cause as Code)
      : 'INTERNAL';
  const fault: Fault = {
    code,
    traceId:
      typeof context.traceId === 'string' && validId.test(context.traceId) ? context.traceId : 'protocol',
  };
  if (
    typeof context.readableOperationId === 'string' &&
    validId.test(context.readableOperationId) &&
    !['DENIED', 'NOT_FOUND', 'ISOLATION'].includes(code)
  )
    fault.operationId = context.readableOperationId;
  return fault;
}
export function fail(code: Code, traceId = 'protocol'): Result<never> {
  return { ok: false, error: mapFault(code, { traceId }) };
}
export function retryHint(code: Code, confirmedNotAccepted = false): 'same-key-later' | 'inspect' | 'stop' {
  if (code === 'BUSY' && confirmedNotAccepted) return 'same-key-later';
  if (['INVALID', 'VERSION', 'DENIED', 'ISOLATION', 'LIMIT', 'NOT_FOUND'].includes(code)) return 'stop';
  return 'inspect';
}

// Local control flow only. Do not interpret arbitrary thrown objects as protocol faults.
class Violation extends Error {
  readonly code: Code;
  constructor(code: Code) {
    super(code);
    this.code = code;
  }
}
export function requireValid(test: unknown, code: Code = 'INVALID'): asserts test {
  if (!test) throw new Violation(code);
}
export function boundary<T>(read: () => T): Result<T> {
  try {
    return ok(read());
  } catch (error) {
    return fail(error instanceof Violation ? error.code : 'INVALID');
  }
}
