import { createHash } from 'node:crypto';
import {
  developmentLimits,
  diagnosticArguments,
  diagnosticParameters,
  fitDiagnostic,
  hash,
  must,
  prepareCommand,
  textDigest,
  toolchainCommand,
} from '@omnioperator/cp-core';
import { fail, validate } from '@omnioperator/protocols';
import { bindDevelopment } from '@omnioperator/rt-adapters/coding-v2';
import type { candidateScope } from './candidate-scope.js';
import type { Options } from './options.js';
import { readResult } from './result.js';
import { toolchainScript } from './toolchain.js';

type View = {
  paths: string[];
  candidate: string;
  source: { snapshot: { file: string; digest: string } } | { state: { file: string; digest: string } };
};

// CP12 and the pinned, standalone guest both enforce this ceiling. The
// registered intent and the project ticket can still end execution earlier.
export const diagnosticTimeoutMs = developmentLimits.bashMs;

// Keep short CP12 commands byte-compatible. For long scripts replace the
// interpreter switch with a private record, never a runnable prefix. Only
// the pinned guest reconstructs it. Each fragment fits both CP12 and P01.
export function diagnosticCommandArgs(windows: boolean, script: string) {
  diagnosticArguments({ command: script });
  const flags = windows
    ? ['-NoLogo', '-NoProfile', '-NonInteractive']
    : ['--noprofile', '--norc', '-o', 'pipefail'];
  const parts = script.match(/.{1,4096}/gsu);
  must(parts);
  if (parts.length === 1) return [...flags, windows ? '-Command' : '-c', script];
  const sha = createHash('sha256').update(script).digest('hex');
  return [...flags, '--omni-script-v1', sha, ...parts];
}

// RT04 wraps the screened result in two more JSON strings. A log made of
// quotes and backslashes can fit the raw byte limit yet overflow the
// model's window. Reduce only the excerpt, never its authenticated fields.
export function diagnosticView<T extends { output: string; truncated: boolean }>(data: T, bytes: number) {
  const render = (units?: number) => JSON.stringify(fitDiagnostic(data, units));
  const fits = (value: string) =>
    Buffer.byteLength(JSON.stringify({ content: JSON.stringify({ untrustedData: value }) })) <= bytes;
  const full = render();
  if (fits(full)) return full;
  let best = render(0);
  must(fits(best), 'LIMIT');
  let lo = 1,
    hi = data.output.length - 1;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const view = render(mid);
    if (fits(view)) {
      best = view;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

// Auxiliary operations have their own ledger and stop evidence. They are
// never mapped to a read, a candidate edit, or a passing unit check.
export function diagnosticBinding(
  options: Options,
  guard: ReturnType<typeof candidateScope>,
  directory: string,
  currentView: () => View,
  project: (text: string) => string,
  observe?: (observation: {
    key: string;
    operationId: string;
    digest: string;
    candidate: string;
    exit: number | null;
  }) => void,
  empty = false,
  excerptBytes = 3200,
) {
  const { host, client, grantId, targetId, outputs, ledger, now, current } = options;
  const { scope, subject } = structuredClone({ scope: options.scope, subject: options.subject });
  must(ledger && scope.tools.includes('shell') && scope.tools.includes('bash'));
  const active = () => now() < scope.expires && current() === guard.binding;
  let pending: { key: string; candidate: string } | undefined;
  const receipts = new Map<string, { operationId: string; digest: string; text: string }>();
  return bindDevelopment({
    client,
    grantId,
    targetId,
    workspace: scope.workspace,
    bindingDigest: hash([guard.binding, targetId, grantId]),
    spec: {
      name: 'bash',
      description:
        (process.platform === 'win32' ? 'Run a Windows PowerShell command' : 'Run a Bash command') +
        ' in a fresh offline candidate. Use omni-tools alone for runtime versions and missing tools. cwd is an existing project-relative directory (default .). timeoutMs up to 3300000. command and optional UTF-8 stdin each allow 12000 code points, 16384 total including JSON escapes. Use stdin for data or scripts (e.g. node -). Non-interactive. Files do not persist. Read exit and untrusted output. Run test unit separately for edits.',
      parameters: JSON.stringify(diagnosticParameters()),
    },
    admit(key, args) {
      try {
        must(active() && !pending && !receipts.has(key) && validate('Digest', key).ok);
        const {
          command: requested,
          cwd = '.',
          timeoutMs = diagnosticTimeoutMs,
          stdin,
        } = diagnosticArguments(args);
        // Bind the expanded script, including its version, into the normal
        // input digest and ticket before registering the command.
        const script =
          requested === toolchainCommand ? toolchainScript(process.platform === 'win32') : requested;
        const shellArgs = diagnosticCommandArgs(process.platform === 'win32', script);
        const command = prepareCommand(
          {
            program: 'bash',
            args: shellArgs,
            cwd,
            shell: true,
            timeoutMs,
            environmentRefs: [],
          },
          ['bash'],
          [],
          scope.tools.includes('shell'),
        ).command;
        const view = currentView();
        must(cwd === '.' || view.paths.some((file) => file.startsWith(cwd + '/')));
        const inputDigest = hash([
          key,
          command,
          view.source,
          view.candidate,
          ...(stdin === undefined ? [] : [textDigest(stdin)]),
          ...(excerptBytes > 3200 ? [{ excerptBytes }] : []),
        ]);
        const auth = guard.authorize({ mode: 'read', tool: 'bash', paths: view.paths, inputDigest });
        guard.authorize({ mode: 'read', tool: 'read', paths: view.paths, inputDigest: auth.digest });
        ledger.check(scope.workspace, view.candidate);
        const packet = JSON.stringify({
          key,
          kind: 'command',
          command,
          ...view.source,
          ...(empty && { empty: true }),
          ...(excerptBytes > 3200 && { excerptBytes }),
          ...(stdin !== undefined && { stdin }),
          diagnostic: process.platform === 'win32' ? 'powershell-v1' : 'bash-v1',
        });
        const chunks = packet.match(/.{1,1800}/gsu);
        if (Buffer.byteLength(packet) > 60000) return fail('LIMIT');
        must(chunks && chunks.join('') === packet);
        const issued = host.register({
          subject,
          key,
          generation: scope.generation,
          assignment: scope.assignment,
          scope: guard.binding,
          // The diagnostic sandbox reserves 10 seconds for the guest and the
          // kernel reserves another 10 seconds for receipt collection.
          timeoutMs: timeoutMs + developmentLimits.receiptMarginMs,
          expires: scope.expires,
          args: chunks,
        });
        if (!issued.ok) return issued;
        try {
          must(active() && issued.value.targetId === targetId);
          ledger.begin({
            key,
            kind: 'command',
            scope: guard.binding,
            actor: scope.actor,
            workspace: scope.workspace,
            request: hash(issued.value),
            input: auth.digest,
            before: view.candidate,
            after: view.candidate,
          });
          pending = { key, candidate: view.candidate };
        } catch {
          host.retire(key);
          return fail('BLOCKED');
        }
        return issued;
      } catch {
        return fail('DENIED');
      }
    },
    collect(key, op) {
      if (!pending) {
        const receipt = receipts.get(key);
        if (receipt)
          must(receipt.operationId === op.operationId && receipt.digest === op.result?.digest, 'UNKNOWN');
        return;
      }
      must(key === pending.key, 'UNKNOWN');
      const { result, operationId } = op;
      if (result?.status === 'ok') {
        must(
          operationId && result.digest && active() && currentView().candidate === pending.candidate,
          'UNKNOWN',
        );
        const raw = readResult(outputs, directory, key, result.digest, excerptBytes > 3200);
        const { exit, status, outputDigest, output, truncated } = raw;
        must(
          hash(raw) === hash({ exit, status, outputDigest, output, truncated }) &&
            typeof output === 'string' &&
            output.isWellFormed() &&
            Buffer.byteLength(JSON.stringify(output)) <= excerptBytes &&
            typeof truncated === 'boolean' &&
            typeof outputDigest === 'string' &&
            /^[a-f0-9]{64}$/.test(outputDigest) &&
            (exit === null
              ? status === 'inconclusive'
              : Number.isInteger(exit) &&
                exit >= 0 &&
                exit <= 255 &&
                status === (exit === 0 ? 'passed' : 'failed')),
          'UNKNOWN',
        );
        ledger.settle(key, guard.binding, operationId, result.digest, pending.candidate);
        const text = diagnosticView(
          {
            kind: 'bash',
            candidate: pending.candidate,
            exit,
            status,
            output: project(output),
            truncated,
          },
          excerptBytes,
        );
        receipts.set(key, { operationId, digest: result.digest, text });
        observe?.({ key, operationId, digest: result.digest, candidate: pending.candidate, exit });
      } else if (result?.effect === 'none') ledger.reject(key, guard.binding, operationId);
      else throw Error('UNKNOWN');
      pending = undefined;
      host.retire(key);
    },
    read(ref) {
      const receipt = receipts.get(ref.key);
      must(
        active() && receipt && receipt.operationId === ref.operationId && receipt.digest === ref.digest,
        'STALE',
      );
      return receipt.text;
    },
  });
}
