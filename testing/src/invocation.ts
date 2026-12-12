import {
  type Approval,
  type Grant,
  type Id,
  type Request,
  type Subject,
  type Result,
  fail,
  ok,
  fingerprint,
  validate,
  sameSubject,
  matchesGrant,
  transition,
} from '@omnioperator/protocols';
import { fixtures, unwrap } from './fixtures.js';

// One-shot approval and invocation probes used to arrange the two commit orders in P04.
export class ApprovalProbe {
  readonly grant: Grant = { ...fixtures().Grant, approval: true };
  readonly approval: Approval = fixtures().Approval;
  permits = 0;
  cancelled = false;
  decide(reviewer: Subject, hash: string, now: number): Result<Approval> {
    if (sameSubject(reviewer, this.grant.subject)) return fail('DENIED');
    if (this.approval.state === 'consumed')
      return hash === this.approval.fingerprint ? ok({ ...this.approval }) : fail('CONFLICT');
    if (now >= this.approval.until || this.approval.state === 'invalid') {
      this.approval.state = 'invalid';
      return fail('STALE');
    }
    if (hash !== this.approval.fingerprint) return fail('CONFLICT');
    if (this.approval.state === 'pending') this.approval.state = 'approved';
    return ok({ ...this.approval });
  }
  consume(request: Request, now: number) {
    const { Binding } = fixtures();
    if (
      !matchesGrant(
        Binding,
        this.grant,
        { action: 'invoke', capability: request.capability, targetId: request.targetId },
        now,
      )
    )
      return fail('DENIED');
    if (
      now >= this.approval.until ||
      this.approval.epoch !== this.grant.epoch ||
      this.approval.grantId !== this.grant.id
    )
      return fail('STALE');
    const hash = fingerprint(Binding.subject, request);
    if (!hash.ok || hash.value !== this.approval.fingerprint) return fail('CONFLICT');
    const next = transition('p04', this.approval.state, 'consumed');
    if (!next.ok) return next;
    this.approval.state = 'consumed';
    this.permits++;
    return ok(undefined);
  }
  revoke() {
    this.grant.status = 'revoked';
    if (this.approval.state === 'consumed') this.cancelled = true;
    else this.approval.state = 'invalid';
  }
}

// Call only after the driver has authorized the request. The durable store is deliberately absent.
export class KeyProbe {
  #results = new Map<string, { hash: string; id: Id }>();
  async admit(subject: Subject, request: Request) {
    const checked = validate('Request', request);
    if (!checked.ok) return checked;
    const key = JSON.stringify([subject.spaceId, subject.principalId, request.key]);
    const hash = unwrap(fingerprint(subject, checked.value));
    const existing = this.#results.get(key);
    if (existing) return hash === existing.hash ? ok(existing.id) : fail('CONFLICT');
    const id = `op${this.#results.size + 1}`;
    this.#results.set(key, { hash, id });
    return ok(id);
  }
  get admissions() {
    return this.#results.size;
  }
}
