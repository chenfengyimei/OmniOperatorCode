import { createHash } from 'node:crypto';
import { fail, ok, type Result } from '@omnioperator/protocols';
import { hash, must, type Scope } from '@omnioperator/cp-core';
import { mirrorApprovals, mountMirror, type MirrorPolicy, type MirrorRequest } from './mirror-v1.js';
import type { Options } from './options.js';

interface Channel {
  request(route: string): Promise<Result<{ status: number; body: string }>>;
  close(): void;
}
type Bound = Pick<Options, 'client' | 'grantId' | 'targetId' | 'subject' | 'host'>;

// A one-use SB08 channel is delivered only during a real K06 dispatch. Receipt
// verification is deferred until the guest has exited and cleanup has settled.
export function prepareDownload(raw: Scope, request: MirrorRequest, ports: MirrorPolicy, bound: Bound) {
  const scope = structuredClone(raw),
    input = structuredClone(request);
  const { key, decisions } = mirrorApprovals(scope, input, ports);
  let operation: string | undefined,
    sent = false,
    connected = false,
    proof: string | undefined;
  const terminal = Promise.withResolvers<string>();
  void terminal.promise.catch(() => {});
  let material: ReturnType<typeof mountMirror> | undefined;
  function active() {
    must(
      ports.current() === hash(scope) &&
        ports.now() < input.deadline &&
        decisions.every((k) => ports.authorized(k)),
      'DENIED',
    );
  }
  async function submit() {
    active();
    must(!sent && scope.actor === bound.subject.principalId && scope.project === bound.subject.spaceId);
    const r = bound.host.register({
      subject: bound.subject,
      key,
      generation: scope.generation,
      assignment: scope.assignment,
      scope: hash(scope),
      timeoutMs: 8000,
      expires: input.deadline,
      args: [key],
    });
    must(r.ok && r.value.targetId === bound.targetId && r.value.isolation === 'isolated');
    sent = true;
    const answer = await bound.client.submit(bound.grantId, r.value);
    must(answer.ok && answer.value.approvalId, 'UNKNOWN');
    operation = answer.value.id;
    return answer.value;
  }
  function connect(id: string, networkPolicy: string, channel: Channel): Result<Channel> {
    if (!operation || operation !== id || networkPolicy !== input.networkPolicy || connected) {
      channel.close();
      return fail('DENIED');
    }
    connected = true;
    let closed = false;
    const digest = Promise.withResolvers<Result<{ status: number; body: string }>>();
    return ok({
      async request(route) {
        if (material || closed || route !== input.route) return fail('DENIED');
        active();
        material = mountMirror(scope, input, {
          current: () => ports.current(),
          now: () => ports.now(),
          target: ports.target,
          authorized: (k) => ports.authorized(k),
          verified: (op, r, v, d) =>
            op === id
              ? !!proof && r === proof && v === input.module.version && d === input.module.digest
              : ports.verified(op, r, v, d),
          async acquire(k, policy) {
            must(!closed && key === k && policy === networkPolicy);
            return {
              operation: id,
              networkPolicy,
              channel,
              async settle(content) {
                active();
                must(!closed && content === input.module.digest);
                digest.resolve(ok({ status: 200, body: content }));
                return terminal.promise;
              },
            };
          },
        });
        void material.catch(() => digest.resolve(fail('DENIED')));
        return digest.promise;
      },
      close() {
        closed = true;
        channel.close();
        digest.resolve(fail('CANCELLED'));
      },
    });
  }
  async function inspect() {
    const v = await bound.client.byKey(key);
    must(v.ok && v.value.id === operation, 'UNKNOWN');
    if (!v.value.receipt || v.value.cleanup !== 'clear') return undefined;
    const receipt = v.value.receipt;
    bound.host.retire(key);
    if (
      !material ||
      receipt.reason !== 'succeeded' ||
      receipt.result !==
        createHash('sha256')
          .update('OMNI-HTTPS ' + input.route + '\n')
          .update(input.module.digest)
          .digest('hex')
    ) {
      terminal.reject(Error('UNVERIFIED'));
      throw Error('UNVERIFIED');
    }
    proof = hash(receipt);
    terminal.resolve(proof);
    active();
    return material;
  }
  return Object.freeze({ key, decisions, submit, connect, inspect });
}
