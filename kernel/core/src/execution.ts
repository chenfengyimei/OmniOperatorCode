import * as P from '@omnioperator/protocols';
import type { Pending, Validator } from '@omnioperator/contracts';
import {
  type Context,
  Signal,
  checked,
  immutable,
  owner,
  requireThat,
  safe,
  take,
  type Unit,
} from './context.js';
import { Gateway, invoke } from './security.js';
import { Registry } from './registry.js';
import { Events } from './events.js';
import { Journal } from './journal.js';

type Attempt = {
  dispatch: P.Dispatch;
  validator: Validator;
  signal: Signal;
  env?: P.Environment;
  stopAt?: number;
  outcome?: P.Outcome;
  renewAt: number;
};
type Probe = { probe: P.Probe; proof: P.Attestation; expiry: number };
export class Engine implements P.Execution {
  readonly c: Context;
  readonly auth: Gateway;
  readonly registry: Registry;
  readonly events: Events;
  readonly journal: Journal;
  readonly running = new Map<string, Attempt>();
  #alarms = new Map<string, Signal>();
  #probes = new Set<Signal>();
  #pumping = false;
  #again = false;
  #closed = false;
  constructor(c: Context) {
    this.c = c;
    this.auth = new Gateway(c);
    this.registry = new Registry(c, this.auth);
    this.events = new Events(c, this.auth);
    this.journal = new Journal(c, this.auth, this.events, this.registry);
    this.journal.onChange = (id) => this.changed(id);
    c.onBlock = () => {
      if (c.timeLost) this.stopAll('shutdown');
      for (const run of this.running.values()) this.#cancel(run);
    };
  }
  #drained = new Set<() => void>();
  async idle() {
    if (this.running.size) await new Promise<void>((done) => this.#drained.add(done));
  }
  async #probe(): Promise<Probe | undefined> {
    const b = this.c.ports.backend;
    if (!b) return;
    const start = this.c.sample();
    const alarm = new Signal();
    this.#probes.add(alarm);
    try {
      const result = await Promise.race([
        b.adapter.probe(),
        this.c.clock.waitUntil(start.monoMs + 1000, alarm).then(() => P.fail('UNAVAILABLE')),
      ]);
      if (!result.ok) return;
      const probe = checked('Probe', result.value);
      if (probe.backendId !== b.backendId || probe.revision !== b.revision) return;
      return {
        probe,
        expiry: start.monoMs + 1000,
        proof: {
          backendId: b.backendId,
          bootId: this.c.boot,
          revision: b.revision,
          level: b.level,
          until: start.wallMs + 1000,
        },
      };
    } catch {
      return;
    } finally {
      alarm.abort();
      this.#probes.delete(alarm);
    }
  }
  #verify(t: Unit, r: P.Request, status?: Probe) {
    const { cap, validator } = this.registry.resolve(t, r.capability);
    requireThat(r.timeoutMs <= this.c.settings.maxTimeoutMs, 'LIMIT');
    requireThat(validator.accepts(immutable(checked('JsonObject', r.args))) === true);
    take(P.backendCheck(cap.definition.isolation, r, status?.probe, status?.proof, this.c.boot, t.now));
    requireThat(status && t.mono < status.expiry, 'UNAVAILABLE');
    return { cap, validator };
  }
  async submit(h: P.Handle, grantId: string, request: P.Request): P.Reply<P.View> {
    const check = this.auth.withUser(h, false, (t, b) => {
      const r = checked('Request', request);
      this.auth.check(t, b, grantId, invoke(r));
      return { r, duplicate: this.journal.existing(t, b, r) };
    });
    if (!check.ok) return check;
    if (check.value.duplicate) return P.ok(check.value.duplicate);
    const { r } = check.value;
    // Check in the continuation that actually enters A. An async wrapper would
    // yield to other synchronous commits after checking the proof's age.
    let probe = await this.#probe();
    if (this.#needsRefresh(probe)) probe = await this.#probe();
    return this.auth.withUser(h, true, (t, b) => {
      const g = this.auth.check(t, b, grantId, invoke(r));
      const existing = this.journal.existing(t, b, r);
      if (existing) return existing;
      // A delayed probe or a slow wall clock must not reset the monotonic
      // lifetime fixed when the handle and grant were issued. Persist the
      // tighter bound once for approval, queueing, leases and recovery.
      const { wall, mono } = this.auth.expiry(t, h, g);
      const expiresAt = Math.min(wall, t.now + (mono - t.mono));
      requireThat(expiresAt > t.now, 'DENIED');
      return this.journal.admit(t, { ...b, expiresAt }, g, r, this.#verify(t, r, probe).cap.definition);
    });
  }
  async get(h: P.Handle, id: string) {
    return this.auth.withUser(h, false, (t, b) =>
      this.journal.view(t, t.need('operation', checked('Id', id)), b),
    );
  }
  async byKey(h: P.Handle, key: string) {
    return this.auth.withUser(h, false, (t, b) =>
      this.journal.view(t, t.need('operation', t.need('request', owner(b.subject, checked('Id', key)))), b),
    );
  }
  async cancel(h: P.Handle, id: string) {
    return this.auth.withUser(h, true, (t, b) => {
      const p = t.need<Pending>('operation', checked('Id', id));
      requireThat(P.sameSubject(p.op.subject, b.subject), 'NOT_FOUND');
      this.journal.stop(t, p, 'cancel');
      return this.journal.view(t, p, b);
    });
  }
  #permit(t: Unit, id: string, probe?: Probe): Attempt | undefined {
    this.c.ready();
    const p = t.need<Pending>('operation', id);
    const { op } = p;
    if (op.phase !== 'ready') return;
    if (this.journal.timeout(t, op)) {
      this.journal.stop(t, p, 'timeout');
      return;
    }
    const match = safe(() => {
      const info = this.#verify(t, op.request, probe);
      const g = this.auth.recheck(t, op);
      requireThat(
        this.c.ports.backend?.backendId === p.backendId &&
          this.c.ports.backend.revision === p.backendRevision &&
          p.config === this.c.ports.config.digest,
        'STALE',
      );
      return { validator: info.validator, approval: info.cap.definition.approval || g.approval };
    });
    if (!match.ok) {
      this.journal.finish(t, p, match.error.code);
      return;
    }
    const lease = this.c.hooks.claim(t, p);
    if (!lease) return;
    this.auth.consume(t, op, match.value.approval);
    this.journal.save(t, p, 'intent');
    this.c.hooks.audit(t, op.subject.spaceId, {
      actor: op.subject,
      action: 'permit',
      decision: 'allow',
      objectId: id,
      grantId: op.grantId,
      capability: op.request.capability,
      proof: op.fingerprint,
    });
    const { capability, targetId, args } = op.request;
    const dispatch = immutable(
      checked('Dispatch', {
        operationId: id,
        capability,
        targetId,
        args,
        lease,
        deadline: op.deadline,
        fingerprint: op.fingerprint,
      }),
    );
    return {
      dispatch,
      validator: match.value.validator,
      signal: new Signal(),
      renewAt: this.#renewal(t, lease, op),
    };
  }
  #renewal(t: Unit, l: P.Lease, op: P.Operation) {
    const remaining = this.c.limit(t, 'lease.' + l.operationId, l.until) - t.mono;
    return remaining <= 1 || l.until === op.deadline ? t.mono + remaining : t.mono + Math.ceil(remaining / 2);
  }
  wake() {
    if (!this.c.admitting || this.c.locked || this.#closed) return;
    this.#again = true;
    if (this.#pumping) return;
    this.#pumping = true;
    void Promise.resolve()
      .then(async () => {
        while (this.#again && this.c.admitting && !this.c.locked) {
          this.#again = false;
          const ready = this.c.run(false, (t) =>
            this.journal.pending(t).filter((x) => x.op.phase === 'ready'),
          );
          if (!ready.ok) {
            this.c.block();
            break;
          }
          for (const { op } of ready.value) {
            if (!this.c.admitting || this.c.locked) break;
            let probe = await this.#probe();
            if (this.#needsRefresh(probe)) probe = await this.#probe();
            if (!this.c.admitting || this.c.locked || this.#closed) break;
            const grant = this.c.run(true, (t) => this.#permit(t, op.id, probe));
            if (!grant.ok) {
              if (grant.error.code !== 'CLOSED') this.c.block();
              break;
            }
            if (!grant.value) continue;
            this.running.set(op.id, grant.value);
            this.#schedule(op.id);
            void this.#run(grant.value).catch(() => this.c.block());
          }
        }
      })
      .catch(() => this.c.block())
      .finally(() => {
        this.#pumping = false;
        if (this.#again) this.wake();
      });
  }
  #cancel(run: Attempt) {
    if (run.signal.aborted) return;
    run.stopAt ??= this.c.sample().monoMs + this.c.settings.closeMs;
    run.signal.abort();
    if (run.env) void this.c.ports.backend?.adapter.cancel(run.env).catch(() => {});
  }
  #needsRefresh(probe: Probe | undefined) {
    if (!probe || !this.c.admitting || this.c.locked || this.#closed) return false;
    const sample = this.c.sample();
    return sample.trusted && (sample.wallMs >= probe.proof.until || sample.monoMs >= probe.expiry);
  }
  changed(id: string) {
    if (this.#closed) return;
    this.#schedule(id);
    this.wake();
  }
  #schedule(id: string) {
    this.#alarms.get(id)?.abort();
    this.#alarms.delete(id);
    const run = this.running.get(id);
    const deadline = this.c.run(false, (t) => {
      const op = t.need<Pending>('operation', id).op;
      if (op.receipt) return;
      let due = this.c.limit(t, op.id, op.deadline);
      if (op.approvalId && op.phase !== 'intent') {
        const a = t.need<P.Approval>('approval', op.approvalId);
        due = Math.min(due, this.c.limit(t, a.id, a.until));
      }
      if (run) {
        if (op.stop) {
          run.stopAt ??= t.mono + this.c.settings.closeMs;
          t.after.push(() => this.#cancel(run));
        }
        due = Math.min(due, run.stopAt ?? run.renewAt);
      }
      return due;
    });
    if (!deadline.ok || deadline.value === undefined) return;
    const alarm = new Signal();
    this.#alarms.set(id, alarm);
    void this.c.clock
      .waitUntil(deadline.value, alarm)
      .then((result) => {
        if (alarm.aborted || this.#closed) return;
        if (!result.ok) {
          this.c.block();
          return;
        }
        this.#tick(id);
      })
      .catch(() => this.c.block());
  }
  #tick(id: string) {
    const run = this.running.get(id);
    const result = this.c.run(true, (t) => {
      const p = t.need<Pending>('operation', id);
      const op = p.op;
      if (op.receipt) return;
      if (!op.stop && (this.journal.timeout(t, op) || this.c.locked))
        this.journal.stop(t, p, this.c.locked ? 'shutdown' : 'timeout');
      if (op.receipt || !run) return;
      if (op.stop) {
        t.after.push(() => this.#cancel(run));
        if (this.c.timeLost || this.journal.timeout(t, op) || t.mono >= (run.stopAt ?? Infinity))
          this.journal.finish(t, p, undefined, run.outcome);
        return;
      }
      const renewed = safe(() => {
        this.auth.recheck(t, op);
        return this.c.hooks.renew(t, p);
      });
      if (!renewed.ok) {
        this.journal.stop(t, p, 'timeout');
        return;
      }
      t.after.push(() => {
        run.renewAt = this.#renewal(t, renewed.value, op);
      });
    });
    if (!result.ok) {
      this.c.block();
      return;
    }
    this.#schedule(id);
  }
  async #run(run: Attempt) {
    const backend = this.c.ports.backend;
    if (!backend) return;
    const { dispatch } = run,
      id = dispatch.operationId;
    let proof: P.StopProof | undefined;
    try {
      const env = take(await backend.adapter.create(dispatch, backend.issue(dispatch)));
      run.env = env;
      const gate = this.c.run(false, (t) => {
        const p = t.need<Pending>('operation', id);
        if (
          !this.c.admitting ||
          this.c.locked ||
          p.op.phase !== 'intent' ||
          p.op.stop ||
          this.journal.timeout(t, p.op)
        )
          return false;
        this.auth.recheck(t, p.op);
        requireThat(this.c.hooks.validLease(t, dispatch.lease), 'TIMEOUT');
        return true;
      });
      if (run.signal.aborted || !gate.ok || !gate.value) {
        run.outcome = {
          operationId: id,
          bootId: dispatch.lease.bootId,
          fence: dispatch.lease.fence,
          status: 'error',
          effect: 'none',
          code: !gate.ok && gate.error.code === 'TIMEOUT' ? 'TIMEOUT' : 'DENIED',
        };
        await backend.adapter.cancel(env);
      } else {
        this.c.hooks.diagnostic('k06', 'dispatch');
        const outcome = checked('Outcome', take(await backend.adapter.execute(env, run.signal)));
        requireThat(P.matchesAttempt(dispatch, outcome), 'STALE');
        const read = this.c.run(false, (t) => t.need<Pending>('operation', id).effect === 'read');
        if (outcome.status === 'ok')
          requireThat(
            outcome.effect === (take(read) ? 'none' : 'applied') &&
              run.validator.returns(immutable(outcome.result ?? null)) === true,
          );
        if (take(read)) requireThat(outcome.effect === 'none');
        run.outcome = outcome;
      }
    } catch {
      this.c.hooks.diagnostic('k06', 'backend', 'UNKNOWN');
    } finally {
      if (run.env) {
        try {
          const stop = checked('StopProof', take(await backend.adapter.destroy(run.env)));
          if (P.stopped(dispatch.lease, backend.backendId, stop)) proof = stop;
        } catch {
          this.c.hooks.diagnostic('k06', 'cleanup', 'UNAVAILABLE');
        }
      }
    }
    if (this.#closed) return;
    const c = this.c.run(true, (t) => {
      const p = t.need<Pending>('operation', id);
      if (!p.op.receipt) this.journal.finish(t, p, undefined, run.outcome, proof);
      else {
        if (p.reviewId && run.outcome) this.c.hooks.late?.(t, p, run.outcome);
        if (proof) this.c.hooks.clear(t, p, proof);
      }
    });
    this.running.delete(id);
    if (!this.running.size) {
      for (const done of this.#drained) done();
      this.#drained.clear();
    }
    if (!c.ok) this.c.block();
    this.wake();
  }
  stopAll(reason: P.Stop) {
    const result = this.c.run(true, (t) => {
      for (const p of this.journal.pending(t)) this.journal.stop(t, p, reason);
    });
    if (!result.ok) this.c.block();
    for (const run of this.running.values()) this.#cancel(run);
    return result;
  }
  close() {
    this.#closed = true;
    for (const probe of this.#probes) probe.abort();
    this.events.drop();
    for (const alarm of this.#alarms.values()) alarm.abort();
    this.#alarms.clear();
  }
}
