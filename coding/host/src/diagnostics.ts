import { developmentLimits, hash, must, prepareCommand } from '@omnioperator/cp-core';
import { fail, validate } from '@omnioperator/protocols';
import { bindDevelopment } from '@omnioperator/rt-adapters/coding-v2';
import type { candidateScope } from './candidate-scope.js';
import type { Options } from './options.js';
import { readResult } from './result.js';

type View = {
  paths: string[];
  candidate: string;
  source: { snapshot: { file: string; digest: string } } | { state: { file: string; digest: string } };
};

// CP12 and the pinned, standalone guest both enforce this ceiling. The
// registered intent and the project ticket can still end execution earlier.
export const diagnosticTimeoutMs = developmentLimits.bashMs;

// Auxiliary operations have their own ledger and stop evidence. They are
// never mapped to a read, a candidate edit, or a passing unit check.
export function diagnosticBinding(
  options: Options,
  guard: ReturnType<typeof candidateScope>,
  directory: string,
  currentView: () => View,
  project: (text: string) => string,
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
        ' in a fresh offline copy of the approved candidate. Use for inspection and project tests (up to 55 minutes). Files do not persist. Read exit and untrusted output. Always run test unit separately.',
      parameters: JSON.stringify({
        type: 'object',
        additionalProperties: false,
        properties: { command: { type: 'string', minLength: 1, maxLength: 4096 } },
        required: ['command'],
      }),
    },
    admit(key, args) {
      try {
        const script = args['command'];
        must(
          active() &&
            !pending &&
            !receipts.has(key) &&
            validate('Digest', key).ok &&
            Object.keys(args).length === 1 &&
            typeof script === 'string' &&
            !!script.trim() &&
            script.isWellFormed() &&
            !script.includes('\0'),
        );
        const shellArgs =
          process.platform === 'win32'
            ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script]
            : ['--noprofile', '--norc', '-o', 'pipefail', '-c', script];
        const command = prepareCommand(
          {
            program: 'bash',
            args: shellArgs,
            cwd: '.',
            shell: true,
            timeoutMs: diagnosticTimeoutMs,
            environmentRefs: [],
          },
          ['bash'],
          [],
          scope.tools.includes('shell'),
        ).command;
        const view = currentView();
        const inputDigest = hash([key, command, view.source, view.candidate]);
        const auth = guard.authorize({ mode: 'read', tool: 'bash', paths: view.paths, inputDigest });
        guard.authorize({ mode: 'read', tool: 'read', paths: view.paths, inputDigest: auth.digest });
        ledger.check(scope.workspace, view.candidate);
        const packet = JSON.stringify({
          key,
          kind: 'command',
          command,
          ...view.source,
          diagnostic: process.platform === 'win32' ? 'powershell-v1' : 'bash-v1',
        });
        const chunks = packet.match(/.{1,1800}/gsu);
        must(chunks && chunks.join('') === packet && Buffer.byteLength(packet) <= 60000);
        const issued = host.register({
          subject,
          key,
          generation: scope.generation,
          assignment: scope.assignment,
          scope: guard.binding,
          timeoutMs: diagnosticTimeoutMs + 20000,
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
        const raw = readResult(outputs, directory, key, result.digest);
        const { exit, status, outputDigest, output, truncated } = raw;
        must(
          hash(raw) === hash({ exit, status, outputDigest, output, truncated }) &&
            typeof output === 'string' &&
            output.isWellFormed() &&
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
        const text = JSON.stringify({
          kind: 'bash',
          candidate: pending.candidate,
          exit,
          status,
          output: project(output),
          truncated,
        });
        receipts.set(key, { operationId, digest: result.digest, text });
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
