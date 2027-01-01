import { lstatSync, realpathSync } from 'node:fs';
import {
  bindScope,
  developmentLimits,
  hash,
  must,
  pathOf,
  prepareCommand,
  textDigest,
  treeDigest,
  type FileEntry,
} from '@omnioperator/cp-core';
import type { Command } from '@omnioperator/cp-contracts';
import { validate } from '@omnioperator/protocols';
import type { Options } from './options.js';
import type { EngineeringLedger } from './ledger.js';
import { staging } from './staging.js';
import { readResult } from './result.js';

export type IsolatedAction =
  | { kind: 'worktree'; candidate: FileEntry[] }
  | { kind: 'command'; command: Command }
  | {
      kind: 'stdio';
      service: string;
      server: string;
      generation: number;
      tool: string;
      schema: Record<string, unknown>;
      args: Record<string, unknown>;
    };

/** Trusted one-shot jobs only. The admission callback must bind the complete request, including the
 * program, candidate, service and files. It is additional to the kernel's grant and approval. */
export function prepareIsolatedAction(
  input: Omit<Options, 'suites' | 'ledger'> & { ledger: EngineeringLedger },
  key: string,
  action: IsolatedAction,
  allow: (digest: string) => boolean,
) {
  const { ledger, host, client, outputs, grantId, targetId, current, now } = input;
  const { scope, subject, entries, plan } = structuredClone({
    scope: input.scope,
    subject: input.subject,
    entries: input.entries,
    plan: action,
  });
  must(
    validate('Digest', key).ok &&
      scope.actor === subject.principalId &&
      scope.project === subject.spaceId &&
      scope.project === ledger.project,
  );
  const dir = lstatSync(outputs);
  must(
    dir.isDirectory() && outputs === realpathSync(outputs) && ['linux', 'win32'].includes(process.platform),
  );
  const location = dir.dev + '/' + dir.ino;
  const guard = bindScope(scope, now, current);
  const before = treeDigest(entries);
  const kind = plan.kind;
  const packet: Record<string, unknown> = { kind, files: entries, key };
  let operationTimeout = 8000;
  must(entries.length > 0);
  if (kind === 'worktree') {
    const old = new Map(entries),
      next = new Map(plan.candidate);
    const diff = [...new Set([...old.keys(), ...next.keys()])].filter((p) => old.get(p) !== next.get(p));
    must(diff.length && next.size > 0 && treeDigest(plan.candidate) !== before);
    guard.authorize({ mode: 'write', tool: kind, paths: diff, inputDigest: treeDigest(plan.candidate) });
    must(
      [...old.keys(), ...next.keys()].every(
        (p) => !/(^|\/)\.git(?:attributes|ignore|modules)$/i.test(pathOf(p)),
      ),
    );
    guard.authorize({
      mode: 'read',
      tool: kind,
      paths: plan.candidate.map(([p]) => p),
      inputDigest: treeDigest(plan.candidate),
    });
    packet['candidate'] = plan.candidate;
  } else if (kind === 'stdio') {
    must(
      validate('Id', plan.service).ok &&
        validate('Id', plan.tool).ok &&
        validate('Pos', plan.generation).ok &&
        plan.schema['type'] === 'object',
    );
    must(entries.length === 1 && entries[0]?.[0] === pathOf(plan.server) && plan.server.endsWith('.mjs'));
    packet['rpc'] = plan;
  } else {
    must(kind === 'command');
    const c = prepareCommand(
      plan.command,
      ['sh', 'node', 'python', 'go', 'rustc', 'gcc'],
      [],
      scope.tools.includes('shell'),
    ).command;
    must(
      c.timeoutMs <= (c.shell ? developmentLimits.bashMs : developmentLimits.checkMs) &&
        (!c.shell || (c.args.length === 2 && c.args[0] === '-c')),
    );
    packet['command'] = c;
    // The kernel budget already includes the command window plus the same
    // receipt margin. Do not clamp the margin back to the command ceiling.
    operationTimeout = c.timeoutMs + developmentLimits.receiptMarginMs;
  }
  const text = JSON.stringify(packet);
  must(Buffer.byteLength(text) <= 60000, 'LIMIT');
  const args = text.match(/.{1,1800}/gsu);
  must(args && args.join('') === text);
  const auth = guard.authorize({
    mode: 'read',
    tool: kind,
    paths: entries.map(([p]) => p),
    inputDigest: hash([key, before, textDigest(text)]),
  });
  const approval = hash([guard.binding, grantId, targetId, auth.digest]);
  // The kernel operation must outlive the command itself long enough to
  // collect its receipt. Keep the margin inside the host's negotiated
  // development timeout instead of the old eight-second intent window.
  function valid() {
    must(now() < scope.expires && current() === guard.binding && allow(approval), 'STALE');
  }
  let sent = false;
  async function submit() {
    valid();
    must(!sent, 'CONFLICT');
    ledger.check(scope.workspace, before);
    const request = host.register({
      subject,
      key,
      generation: scope.generation,
      assignment: scope.assignment,
      scope: guard.binding,
      timeoutMs: operationTimeout,
      expires: scope.expires,
      args: args as string[],
    });
    must(request.ok);
    try {
      must(
        request.value.targetId === targetId &&
          request.value.key === key &&
          request.value.isolation === 'isolated',
      );
      if (plan.kind === 'worktree') {
        const stage = staging.get(ledger);
        if (stage?.prepare)
          stage.pending = stage.prepare(
            {
              key,
              scope: guard.binding,
              actor: scope.actor,
              workspace: scope.workspace,
              before,
              after: treeDigest(plan.candidate),
            },
            plan.candidate,
          );
      }
      ledger.begin({
        key,
        kind,
        scope: guard.binding,
        actor: scope.actor,
        workspace: scope.workspace,
        request: hash(request.value),
        input: auth.digest,
        before,
        after: before,
      });
    } catch (e) {
      host.retire(key);
      throw e;
    }
    sent = true;
    valid();
    const submitted = await client.submit(grantId, request.value);
    must(submitted.ok, 'UNKNOWN');
    return { id: submitted.value.id, approvalId: submitted.value.approvalId };
  }
  async function inspect() {
    valid();
    must(sent);
    const response = await client.byKey(key);
    valid();
    must(response.ok, 'UNKNOWN');
    const v = response.value,
      r = v.receipt;
    if (
      v.phase !== 'settled' ||
      v.cleanup !== 'clear' ||
      !r ||
      r.operationId !== v.id ||
      r.effect === 'unknown'
    )
      return { state: 'pending' as const };
    if (r.reason !== 'succeeded') {
      must(r.effect === 'none', 'UNKNOWN');
      ledger.reject(key, guard.binding, v.id);
      host.retire(key);
      return { state: 'rejected' as const };
    }
    must(typeof r.result === 'string', 'UNKNOWN');
    const result = readResult(outputs, location, key, r.result);
    if (kind === 'worktree') {
      must(
        [result.base, result.candidate, result.tree].every(
          (x) => typeof x === 'string' && /^[a-f0-9]{40}$/.test(x),
        ) &&
          result.base !== result.candidate &&
          result.clean === true,
      );
      must(
        hash(result) ===
          hash({ base: result.base, candidate: result.candidate, tree: result.tree, clean: true }),
      );
    } else if (kind === 'stdio') {
      must(
        typeof result.text === 'string' && hash(result) === hash({ text: result.text, trust: 'untrusted' }),
      );
    } else {
      must(
        ['passed', 'failed', 'inconclusive'].includes(result.status) &&
          validate('Digest', result.outputDigest).ok &&
          (result.exit === null || Number.isInteger(result.exit)),
      );
      must(
        (result.status === 'inconclusive' || (result.status === 'passed') === (result.exit === 0)) &&
          hash(result) ===
            hash({ status: result.status, exit: result.exit, outputDigest: result.outputDigest }),
      );
    }
    ledger.settle(key, guard.binding, v.id, r.result, before);
    host.retire(key);
    return {
      state: 'settled' as const,
      id: v.id,
      digest: r.result,
      kind: kind as 'command' | 'stdio' | 'worktree',
      result: result as Readonly<Record<string, unknown>>,
    };
  }
  return Object.freeze({ approval, submit, inspect });
}
