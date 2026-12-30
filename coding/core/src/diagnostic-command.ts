import { developmentLimits } from './development-limits.js';
import { must, pathOf } from './scope.js';

// CP owns the model-facing scalar arguments. The program, its flags,
// environment, and the engineering snapshot always come from the host.
export function diagnosticParameters(extended = true) {
  // The complete escaped call still has to fit RT07 and the guest packet.
  const commandText = { type: 'string', minLength: 1, maxLength: 12000 };
  const pathText = { type: 'string', minLength: 1, maxLength: 4096 };
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      command: commandText,
      ...(extended && {
        cwd: pathText,
        timeoutMs: { type: 'integer', minimum: 1, maximum: developmentLimits.bashMs },
        stdin: { type: 'string', maxLength: 12000 },
      }),
    },
    required: ['command'],
  };
}

// Only scalar errors that a model can correct before admission. Unknown
// selectors, malformed text and path violations remain hard refusals.
export class DiagnosticArgumentFault extends Error {
  readonly field: 'command' | 'stdin' | 'timeoutMs';
  constructor(field: DiagnosticArgumentFault['field']) {
    super('INVALID');
    this.field = field;
  }
}

export function diagnosticArguments(args: Readonly<Record<string, unknown>>, extended = true) {
  const { command, cwd, timeoutMs, stdin } = args;
  const keys = diagnosticParameters(extended).properties;
  must(
    (Object.getPrototypeOf(args) === Object.prototype || Object.getPrototypeOf(args) === null) &&
      Object.keys(args).every((key) => Object.hasOwn(keys, key)),
  );
  for (const value of Object.values(args))
    if (typeof value === 'string') must(value.isWellFormed() && !value.includes('\0'));
  must(cwd === undefined || (typeof cwd === 'string' && (cwd === '.' || pathOf(cwd) === cwd)));
  if (
    !Object.hasOwn(args, 'command') ||
    typeof command !== 'string' ||
    !command.trim() ||
    Array.from(command).length > keys.command.maxLength
  )
    throw new DiagnosticArgumentFault('command');
  if (
    timeoutMs !== undefined &&
    (typeof timeoutMs !== 'number' ||
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > developmentLimits.bashMs)
  )
    throw new DiagnosticArgumentFault('timeoutMs');
  if (stdin !== undefined && (typeof stdin !== 'string' || Array.from(stdin).length > 12000))
    throw new DiagnosticArgumentFault('stdin');
  return {
    command,
    ...(cwd !== undefined && { cwd }),
    ...(timeoutMs !== undefined && { timeoutMs }),
    ...(stdin !== undefined && { stdin }),
  };
}

// Fit optional text, never the receipt itself. Only shorten an already
// screened value. Never expose a partial line from a discarded prefix.
export function fitDiagnostic<T extends { output?: string; truncated?: boolean } | { status: string }>(
  data: T,
  units?: number,
): T {
  if (units === undefined || !('output' in data) || !data.output || data.output.length <= units) return data;
  const text = data.output;
  const start = text.indexOf('\n', text.length - units - 1);
  const head = text.slice(0, units);
  const output =
    start >= 0 && text.slice(start + 1).trim()
      ? text.slice(start + 1)
      : head.isWellFormed()
        ? head
        : head.slice(0, -1);
  return { ...data, output, truncated: true };
}
