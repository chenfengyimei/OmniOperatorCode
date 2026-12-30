import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util';
import { developmentLimits, diagnosticArguments, diagnosticParameters } from '@omnioperator/cp-core';
import { privateText, requireThat, safeText } from '@omnioperator/product-core';
import {
  agentCapabilities,
  type AgentExecutionKind,
  type ExecutionRequestKind,
} from './agent-capabilities.js';

export type DiagnosticShell = 'bash-v1' | 'powershell-v1';

export function isDiagnosticShell(value: unknown): value is DiagnosticShell {
  return value === 'bash-v1' || value === 'powershell-v1';
}

// Enable only under a matching approved engineering scope. Fixed rechecks
// and terminal leases have separate, immutable execution policies.
export function diagnostics(spec: { diagnostic?: DiagnosticShell; verification?: string }) {
  // `bash` remains the stable internal coding-pack tool name. On Windows the
  // sealed guest maps that name to PowerShell, so protocol and recovery
  // records stay compatible while the user gets the native shell.
  return isDiagnosticShell(spec.diagnostic) && !spec.verification ? ['bash'] : [];
}

// The model and the bridge can narrow, never enlarge, the CP bindings.
// A local inference endpoint can consume approved project extensions.
// A remote provider may not receive them, even from a stale declaration.
export function workerToolNames(
  execution: AgentExecutionKind,
  provider: string,
  extras: readonly string[],
  scope: {
    createRoots?: string[];
    diagnostic?: DiagnosticShell;
    commandOnly?: ExecutionRequestKind;
    verification?: string;
  } = {},
) {
  const terminal =
    diagnostics(scope).length > 0 &&
    scope.diagnostic === (execution === 'windows-powershell' ? 'powershell-v1' : 'bash-v1');
  return agentCapabilities(execution, {
    create: !!scope.createRoots?.length,
    extras: provider === 'local' ? extras : [],
    terminal,
    ...(scope.verification
      ? { observation: 'test' }
      : scope.commandOnly && { observation: scope.commandOnly }),
  }).tools;
}

// Use exactly the closed schema advertised by this execution peer. A stale or
// malformed child tool must not silently become a more powerful parent call.
export function commandSchema(schema: unknown) {
  if (isDeepStrictEqual(schema, diagnosticParameters())) return 'extended';
  if (isDeepStrictEqual(schema, diagnosticParameters(false))) return 'basic';
  return undefined;
}

// Command and unit check requests are flat. Count the original keys before
// accepting the parsed object so a duplicate cannot change the operation.
export function checkArguments(raw: string): Record<string, unknown> {
  const args = JSON.parse(raw);
  requireThat(args && typeof args === 'object' && !Array.isArray(args), 'DENIED');
  const keys = Array.from(raw.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/g)).filter((m) => m[1]).length;
  requireThat(
    keys === Object.keys(args).length &&
      Object.values(args).every((v) => typeof v === 'string' || typeof v === 'number'),
    'DENIED',
  );
  return args;
}

export function commandInput(args: Record<string, unknown>, parameters: string) {
  const version = commandSchema(JSON.parse(parameters));
  if (!version) throw Error('DENIED');
  for (const value of Object.values(args))
    if (
      typeof value === 'string' &&
      (privateText(value) || safeText(value.replaceAll('\r\n', '\n')) !== value.replaceAll('\r\n', '\n'))
    )
      throw Error('DENIED');
  return diagnosticArguments(args, version === 'extended');
}

export function diagnosticOutput(input: string) {
  const clean = safeText(stripVTControlCharacters(input));
  // Stack traces can refer to the same scratch directory in native,
  // slash-normalized or JSON-escaped form. Retain the project-relative part.
  const text = clean
    .replaceAll(
      /(?:file:\/\/\/)?[a-z]:[\\/]+[^:"<>\r\n|?*]{0,2048}?omni-win-[\w-]+[\\/]+temp[\\/]+(?:job|streams)-[\w-]+(?:[\\/]+|(?=$|[\s":)]))/gi,
      './',
    )
    .replaceAll(/\/tmp\/job-[\w-]+(?:\/|(?=$|[\s":)]))/g, './')
    .replaceAll(/\/work\/out\/build-[\w-]+(?:\/|(?=$|[\s":)]))/g, './');
  if (
    privateText(input) ||
    privateText(clean) ||
    privateText(text) ||
    /(?:oc_sk_|sk-|ghp_)\S|(?:bearer|authorization)\s+|(?:password|token|secret|api[_-]?key|authorization)["']?\s*[:=]/i.test(
      text,
    )
  )
    return '[sensitive output withheld]';
  return text;
}

// An inconclusive command has no exit code. Never interpret a contradictory
// receipt as a passing test or successful shell investigation.
export function validCode(exit: unknown) {
  return exit === null || (typeof exit === 'number' && Number.isInteger(exit) && exit >= 0 && exit <= 255);
}

export function validExit(status: unknown, exit: unknown) {
  return validCode(exit) && status === (exit === null ? 'inconclusive' : exit === 0 ? 'passed' : 'failed');
}

export const isDigest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// The module driver, child investigator and journal must agree on which
// observations can prove an outcome. Argument and owner binding stay local.
export function validCheck(tool: 'test' | 'bash', data: Record<string, unknown>) {
  const { candidate, status, exit, output, truncated } = data;
  if (!isDigest(candidate) || !validExit(status, exit)) return false;
  const excerpt =
    typeof output === 'string' &&
    output.isWellFormed() &&
    Buffer.byteLength(JSON.stringify(output)) <= developmentLimits.diagnosticBytes &&
    typeof truncated === 'boolean' &&
    diagnosticOutput(output) === output;
  if (tool === 'bash') return data['kind'] === 'bash' && excerpt;
  const details = Object.hasOwn(data, 'output') || Object.hasOwn(data, 'truncated');
  return (
    data['kind'] !== 'bash' &&
    isDigest(data['outputDigest']) &&
    (!details || (status === 'failed' && excerpt))
  );
}
