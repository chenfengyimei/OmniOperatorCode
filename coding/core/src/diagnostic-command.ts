import { developmentLimits } from './development-limits.js';
import { must, pathOf } from './scope.js';

// CP owns the model-facing scalar arguments. The program, its flags,
// environment, and the engineering snapshot always come from the host.
export function diagnosticParameters(extended = true) {
  const text = { type: 'string', minLength: 1, maxLength: 4096 };
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      command: text,
      ...(extended && {
        cwd: { ...text },
        timeoutMs: { type: 'integer', minimum: 1, maximum: developmentLimits.bashMs },
        stdin: { type: 'string', maxLength: 12000 },
      }),
    },
    required: ['command'],
  };
}

export function diagnosticArguments(args: Readonly<Record<string, unknown>>, extended = true) {
  const { command, cwd, timeoutMs, stdin } = args;
  const keys = diagnosticParameters(extended).properties;
  const valid = (s: unknown, max: number): s is string =>
    typeof s === 'string' && s.isWellFormed() && !s.includes('\0') && Array.from(s).length <= max;
  must(Object.hasOwn(args, 'command') && Object.keys(args).every((key) => Object.hasOwn(keys, key)));
  must(valid(command, 4096) && command.trim());
  must(cwd === undefined || (valid(cwd, 4096) && (cwd === '.' || pathOf(cwd) === cwd)));
  must(
    timeoutMs === undefined ||
      (typeof timeoutMs === 'number' &&
        Number.isSafeInteger(timeoutMs) &&
        timeoutMs > 0 &&
        timeoutMs <= developmentLimits.bashMs),
  );
  must(stdin === undefined || valid(stdin, 12000));
  return {
    command,
    ...(cwd !== undefined && { cwd }),
    ...(timeoutMs !== undefined && { timeoutMs }),
    ...(stdin !== undefined && { stdin }),
  };
}
