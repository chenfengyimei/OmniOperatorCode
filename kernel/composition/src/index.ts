import * as P from '@omnioperator/protocols';
import type {
  AdminMap,
  AdminRole,
  BackendBinding,
  Database,
  Definition,
  Pending,
  Principal,
  Reconcile,
  TrustedPlugin,
  Validator,
  Verification,
} from '@omnioperator/contracts';
import {
  Context,
  Engine,
  Lifecycle,
  type Hooks,
  checked,
  hash,
  key,
  requireThat,
  safe,
  take,
} from '@omnioperator/core';
import {
  AuditLog,
  Messages,
  Persistence,
  Plugins,
  Recovery,
  Resources,
  Tasks,
  configuration,
  system,
  type Occupancy,
} from '@omnioperator/services';
import { bindClient, type Client } from '@omnioperator/sdk';
import { LocalPaths, SystemClock, residentBytes, systemIds } from '@omnioperator/platform';
import { openMemory, openSQLite } from '@omnioperator/storage';
import { Diagnostics } from '@omnioperator/diagnostics';
import { claim, claimCoordination, type CoordinationPort } from './profile.js';

export type { Client, MessageStatus } from '@omnioperator/sdk';
export type {
  AdminMap,
  AdminRole,
  BackendBinding,
  Database,
  Definition,
  Finding,
  Principal,
  Reconcile,
  Rows,
  TrustedPlugin,
  Validator,
  Verification,
} from '@omnioperator/contracts';

export type Sink = (record: Readonly<P.Diagnostic>) => void | Promise<void>;
export type StorageFactory = (clock: P.Clock, bootId: string, storeId: string) => P.Result<Database>;
export type Options = {
  storage:
    | { kind: 'memory' }
    | { kind: 'sqlite'; directory: string }
    | { kind: 'adapter'; open: StorageFactory };
  principals: readonly Principal[];
  clock?: P.Clock;
  ids?: P.IdSource;
  host?: Partial<P.Settings>;
  instance?: Partial<P.Settings>;
  backend?: BackendBinding;
  definitions?: readonly Definition[];
  plugins?: readonly TrustedPlugin[];
  reconcile?: Reconcile;
  verify?: Verification;
  sink?: Sink;
};
export type Management = Readonly<
  Pick<P.Identity, 'invalidate'> &
    Pick<P.Authorization, 'grant' | 'revoke' | 'decide'> &
    Pick<P.Plugins, 'activate' | 'disable' | 'unload'> &
    Pick<P.Auditing, 'listAudit'> &
    Pick<P.Recovery, 'appendEvidence' | 'resolveReview'> & {
      admin<R extends AdminRole>(role: R, space: string): P.Result<AdminMap[R]>;
      connect(admin: P.Admin<'identity'>, subject: P.Subject, expiresAt: number): P.Reply<Client>;
      pluginClient(admin: P.Admin<'plugin'>, id: string): P.Result<{ subject: P.Subject; client: Client }>;
      approval(admin: P.Admin<'approval'>, id: string): P.Result<P.Approval>;
      review(
        admin: P.Admin<'review'>,
        id: string,
      ): P.Result<{
        review: P.Review;
        evidence: P.Evidence[];
        lease: P.Lease | undefined;
        decision: P.Decision | undefined;
      }>;
      inspect(admin: P.Admin<'review'>, id: string): P.Reply<void>;
      metrics(admin: P.Admin<'diagnostics'>): P.Result<P.Sample[]>;
    }
>;
export type Kernel = Readonly<
  Pick<P.Lifecycle, 'start' | 'health' | 'close'> & {
    management(): P.Result<Management>;
    recovery(): P.Result<P.RecoveryReport>;
  }
>;

function captureValidator(v: Validator): Validator {
  requireThat(v && typeof v.accepts === 'function' && typeof v.returns === 'function');
  return { input: v.input, output: v.output, accepts: v.accepts.bind(v), returns: v.returns.bind(v) };
}

// Snapshot policy data. Keep live services (clocks, factories and adapters) by identity.
function capture(input: Options): Options {
  const { storage, backend, definitions, plugins } = input;
  const options: Options = {
    ...input,
    storage:
      storage.kind === 'adapter' ? { kind: 'adapter', open: storage.open.bind(storage) } : { ...storage },
    principals: input.principals.map(({ role, actor }) => ({ role, actor: checked('Subject', actor) })),
  };
  if (input.host !== undefined) options.host = checked('JsonObject', input.host);
  if (input.instance !== undefined) options.instance = checked('JsonObject', input.instance);
  if (backend)
    options.backend = {
      backendId: backend.backendId,
      revision: backend.revision,
      adapter: backend.adapter,
      issue: backend.issue.bind(backend),
    };
  if (definitions)
    options.definitions = definitions.map(({ declaration, validator }) => ({
      declaration: checked('Declaration', declaration),
      validator: captureValidator(validator),
    }));
  if (plugins)
    options.plugins = plugins.map(({ manifest, factory, validators, spaceId }) => ({
      manifest: checked('Manifest', manifest),
      factory,
      spaceId,
      validators: validators.map(captureValidator),
    }));
  return options;
}

function open(options: Options, clock: P.Clock, bootId: string, storeId: string): P.Result<Database> {
  const storage = options.storage;
  if (storage.kind === 'memory') return openMemory(clock, bootId, storeId);
  if (storage.kind === 'adapter') return storage.open(clock, bootId, storeId);
  if (storage.kind !== 'sqlite') return P.fail('INVALID');
  const paths = new LocalPaths();
  return safe(() => {
    const root = take(paths.open(storage.directory));
    // SQLite may open these companions during recovery as well as during a live write.
    for (const file of ['kernel.db-journal', 'kernel.db-wal', 'kernel.db-shm'])
      take(paths.resolveLocal(root, [file]));
    const path = take(paths.path(take(paths.resolveLocal(root, ['kernel.db']))));
    return take(openSQLite(path, clock, bootId, storeId));
  });
}
// Read only the authoritative K12/K13 settlement. Never clear a lease from the sandbox.
function confirmedRelease(db: Database, proof: P.StopProof, space: string, target: string, revision: number) {
  const result = db.atomic(false, (rows) =>
    safe(() => {
      const id = proof.operationId;
      const released = rows.get('released', id),
        operation = rows.get('operation', id);
      if (!released || !operation) return false;
      const item = JSON.parse(released) as Occupancy;
      const pending = JSON.parse(operation) as Pending;
      if (!pending.reviewId || !pending.resolution || pending.op.id !== id || pending.op.phase !== 'settled')
        return false;
      const entry = rows.get('decision', pending.reviewId);
      if (!entry) return false;
      const decision = checked('Decision', JSON.parse(entry));
      const lease = checked('Lease', item.lease);
      return (
        decision.reviewId === pending.reviewId &&
        decision.finding === pending.resolution &&
        lease.state === 'released' &&
        lease.targetId === target &&
        lease.spaceId === space &&
        item.revision === revision &&
        P.stopped(lease, item.backendId, proof) &&
        P.stopped(lease, item.backendId, item.proof)
      );
    }),
  );
  return result.ok && result.value;
}

function wire(
  options: Options,
  clock: P.Clock,
  ids: P.IdSource,
  db: Database,
  config: P.ConfigSnapshot,
  level: P.Isolation,
  renewed?: (lease: P.Lease) => void,
  coordination?: CoordinationPort,
) {
  let resources!: Resources;
  let stopCoordinationWatch = () => {};
  const coordinatedClaim = (t: import('@omnioperator/core').Unit, p: Pending) => {
    if (!coordination) return resources.claim(t, p);
    const physical = coordination.key(p.op.subject.spaceId, p.op.request.targetId);
    if (!physical) return;
    const logical = key(p.op.subject.spaceId, p.op.request.targetId);
    const localNext = (t.get<number>('fence', logical) ?? 0) + 1;
    const remoteNext = coordination.next();
    if (!remoteNext.ok) {
      // A temporary SQLite lock leaves the request queued. Any other
      // coordination failure means the physical fact is no longer usable.
      if (remoteNext.error.code !== 'BUSY') c.block();
      return;
    }
    const nextFence = Math.max(localNext, remoteNext.value);
    if (!Number.isSafeInteger(nextFence)) return;
    const input = {
      key: physical,
      operationId: p.op.id,
      bootId: c.boot,
      fence: nextFence,
      until: Math.min(p.op.deadline, t.now + c.settings.leaseMs),
    } satisfies Parameters<CoordinationPort['claim']>[0];
    const reserved = coordination.claim(input);
    if (!reserved.ok) {
      // BUSY belongs to another owner and can be retried after its release.
      // CONFLICT, STALE, or an unavailable ledger can otherwise leave this
      // operation in ready forever while a physical row remains held.
      if (reserved.error.code !== 'BUSY') c.block();
      return;
    }
    const previousFence = t.get<number>('fence', logical);
    t.set('fence', logical, nextFence - 1);
    const lease = resources.claim(t, p);
    if (!lease || lease.fence !== nextFence) {
      if (previousFence === undefined) t.rows.remove('fence', logical);
      else t.set('fence', logical, previousFence);
      const released = coordination.release(input);
      if (!released.ok) c.block();
      return;
    }
    return lease;
  };
  const coordinatedClear = (t: import('@omnioperator/core').Unit, p: Pending, proof?: P.StopProof) => {
    resources.clear(t, p, proof);
    if (!coordination) return;
    const item = t.get<Occupancy>('released', p.op.id);
    if (!item) return;
    const physical = coordination.key(item.lease.spaceId, item.lease.targetId);
    if (!physical) {
      c.block();
      return;
    }
    const input = {
      key: physical,
      operationId: item.lease.operationId,
      bootId: item.lease.bootId,
      fence: item.lease.fence,
    } satisfies Parameters<CoordinationPort['release']>[0];
    t.after.push(() => {
      const released = coordination.release(input);
      if (!released.ok) c.block();
    });
  };
  const hooks: Hooks = {
    audit: (t, space, entry) => log.append(t, space, entry),
    attach: (t, op) => tasks.attach(t, op),
    settle: (t, op, resolution) => tasks.settle(t, op, resolution),
    checkpoint: (t, p) => recovery.checkpoint(t, p),
    openReview: (t, p) => recovery.openReview(t, p),
    late: (t, p, outcome) => recovery.late(t, p, outcome),
    blocked: (t, space, target) => resources.blocked(t, space, target),
    claim: coordinatedClaim,
    validLease: (t, lease) => resources.validLease(t, lease),
    renew: (t, p) => {
      const lease = resources.renew(t, p);
      if (renewed) {
        const committed = { ...lease };
        t.after.push(() => renewed(committed));
      }
      return lease;
    },
    fence: (t, p) => resources.fence(t, p),
    clear: coordinatedClear,
    held: (t, id) => resources.held(t, id),
    diagnostic: (module, event, code) => {
      const at = clock.sample().wallMs;
      if (event === 'dispatch') sample('dispatch_total', ++dispatched);
      if (event === 'settled') sample('settled_total', ++settled);
      diagnostics.emit({
        module,
        event,
        at,
        traceId: c.boot,
        level: code ? 'warn' : 'info',
        ...(code ? { code } : {}),
      });
    },
  };
  const c = new Context({
    db,
    clock,
    ids,
    config,
    hooks,
    // Only the trusted host selects the proof ceiling. The adapter's probe cannot upgrade it.
    ...(options.backend ? { backend: { ...options.backend, level } } : {}),
  });
  const e = new Engine(c),
    log = new AuditLog(c),
    tasks = new Tasks(e),
    messages = new Messages(e);
  resources = new Resources(c);
  if (coordination?.watch) stopCoordinationWatch = coordination.watch(() => e.wake());
  const persistence = new Persistence(c),
    recovery = new Recovery(e, resources, options.verify),
    plugins = new Plugins(e, options.plugins ?? []);
  const diagnostics = new Diagnostics(
    clock,
    (admin) => safe(() => c.admin('diagnostics', admin)).ok,
    options.sink,
  );
  const sample = (name: P.Sample['name'], value: number) =>
    diagnostics.observe({ name, value: Math.min(Number.MAX_SAFE_INTEGER, value), at: clock.sample().wallMs });
  let dispatched = 0,
    settled = 0;
  const authority = new Map<string, object>();
  for (const { role, actor } of options.principals) {
    const id = key(role, actor.spaceId);
    requireThat(!authority.has(id), 'CONFLICT');
    authority.set(id, c.issue(role, actor));
  }
  const stats = () => {
    const result = c.run(false, (t) => resources.stats(t));
    return {
      admitting: c.admitting && !c.locked && result.ok,
      ...(result.ok ? result.value : { blocked: 0, active: 0 }),
    };
  };
  const sdk = (handle: P.Handle) =>
    bindClient(handle, { execution: e, registry: e.registry, events: e.events, tasks, messages });
  const control: Management = Object.freeze({
    admin<R extends AdminRole>(role: R, space: string): P.Result<AdminMap[R]> {
      const token = authority.get(key(role, space));
      return token ? P.ok(token as AdminMap[R]) : P.fail('DENIED');
    },
    async connect(admin: P.Admin<'identity'>, subject: P.Subject, expiresAt: number): P.Reply<Client> {
      const binding = await e.auth.bind(admin, subject, expiresAt);
      return binding.ok ? P.ok(sdk(binding.value)) : binding;
    },
    pluginClient(admin: P.Admin<'plugin'>, id: string) {
      const ref = plugins.binding(admin, id);
      return ref.ok ? P.ok({ subject: ref.value.subject, client: sdk(ref.value.handle) }) : ref;
    },
    invalidate: e.auth.invalidate.bind(e.auth),
    grant: e.auth.grant.bind(e.auth),
    revoke: e.auth.revoke.bind(e.auth),
    approval(admin: P.Admin<'approval'>, id: string) {
      return c.access(true, (t) => {
        const actor = c.admin('approval', admin);
        const a = t.need<P.Approval>('approval', checked('Id', id), 'DENIED');
        const op = t.need<Pending>('operation', a.operationId).op;
        requireThat(op.subject.spaceId === actor.spaceId && !P.sameSubject(actor, op.subject), 'DENIED');
        log.append(t, actor.spaceId, { actor, action: 'access', decision: 'allow', objectId: id });
        return a;
      });
    },
    decide: e.auth.decide.bind(e.auth),
    activate: plugins.activate.bind(plugins),
    disable: plugins.disable.bind(plugins),
    unload: plugins.unload.bind(plugins),
    listAudit: log.listAudit.bind(log),
    review: recovery.read.bind(recovery),
    appendEvidence: recovery.appendEvidence.bind(recovery),
    resolveReview: recovery.resolveReview.bind(recovery),
    async inspect(admin: P.Admin<'review'>, id: string) {
      const allowed = c.run(true, (t) => {
        const actor = c.admin('review', admin);
        const p = t.need<Pending>('operation', checked('Id', id), 'DENIED');
        requireThat(actor.spaceId === p.op.subject.spaceId, 'DENIED');
        log.append(t, actor.spaceId, { actor, action: 'access', decision: 'allow', objectId: id });
      });
      return allowed.ok ? recovery.inspect(id) : allowed;
    },
    metrics(admin: P.Admin<'diagnostics'>) {
      const read = c.run(true, (t) => {
        const actor = c.admin('diagnostics', admin);
        log.append(t, actor.spaceId, { actor, action: 'access', decision: 'allow' });
        return t.list<P.Review>('review').filter((r) => r.state === 'open').length;
      });
      if (!read.ok) return read;
      const counts = stats();
      sample('active', counts.active);
      sample('blocked', counts.blocked);
      sample('review_open', read.value);
      sample('rss_bytes', residentBytes());
      sample('dispatch_total', dispatched);
      sample('settled_total', settled);
      return diagnostics.snapshot(admin);
    },
  } satisfies Management);
  return {
    c,
    e,
    control,
    stats,
    plugins,
    recovery,
    persistence,
    messages,
    sample,
    diagnostics,
    stopCoordinationWatch,
  };
}

function checkCoordination(k: ReturnType<typeof wire>, coordination: CoordinationPort): P.Result<void> {
  const occupied = k.c.run(false, (t) => t.list<Occupancy>('occupied'));
  if (!occupied.ok) return occupied;
  return safe(() => {
    const current = coordination.current();
    requireThat(current.ok, 'BLOCKED');
    for (const item of occupied.value) {
      const physical = coordination.key(item.lease.spaceId, item.lease.targetId);
      requireThat(physical, 'BLOCKED');
      const observed = coordination.inspect({
        key: physical,
        operationId: item.lease.operationId,
        bootId: item.lease.bootId,
        fence: item.lease.fence,
      });
      requireThat(observed.ok && observed.value === 'held', 'BLOCKED');
    }
    if (
      current.value &&
      !occupied.value.some((item) => item.lease.operationId === current.value?.operationId)
    ) {
      const operation = k.c.run(false, (t) =>
        t.get<Pending>('operation', current.value?.operationId ?? 'missing'),
      );
      requireThat(operation.ok, 'BLOCKED');
      if (operation.value?.op.phase === 'settled') {
        const localReleased = k.c.run(false, (t) =>
          t.get<Occupancy>('released', current.value?.operationId ?? 'missing'),
        );
        requireThat(localReleased.ok && localReleased.value, 'BLOCKED');
        const item = localReleased.value;
        const physical = coordination.key(item.lease.spaceId, item.lease.targetId);
        requireThat(
          physical &&
            physical === current.value.key &&
            item.lease.operationId === current.value.operationId &&
            item.lease.bootId === current.value.bootId &&
            item.lease.fence === current.value.fence &&
            item.lease.state === 'released',
          'BLOCKED',
        );
        const releasedCoordination = coordination.release(current.value);
        requireThat(releasedCoordination.ok, 'BLOCKED');
      } else if (!operation.value && current.value.bootId === k.c.boot) {
        // A reservation made by this boot whose transaction rolled back is safe to remove.
        const released = coordination.release(current.value);
        requireThat(released.ok, 'BLOCKED');
      } else if (!operation.value) {
        // Another boot owns this physical target. It is a valid queueing
        // condition, so keep this kernel available and let K12 refuse only
        // the conflicting dispatch until the owner releases the row.
        return;
      } else {
        // A non-settled operation without a matching local occupancy is an
        // uncertain cross-database commit. Keep the physical row and require
        // the K13 review path instead of retrying the side effect.
        requireThat(false, 'BLOCKED');
      }
    }
  });
}

// This factory belongs to the trusted host. Hand out only the client produced by connect().
export function createKernel(input: Options): Kernel {
  const selected = claim(input);
  const coordination = claimCoordination(input);
  const captured = safe(() => capture(input));
  const clock = input.clock ?? new SystemClock(),
    ids = input.ids ?? systemIds;
  const boot = ids.newId();
  const bootId = boot.ok ? boot.value : 'unavailable';
  const requested = captured.ok
    ? configuration.resolveConfig(captured.value.host, captured.value.instance)
    : captured;
  let kernel: ReturnType<typeof wire> | undefined;
  let ready = false,
    startedAt = 0,
    report: P.RecoveryReport | undefined;
  const life = new Lifecycle({
    bootId,
    clock,
    budget: requested.ok ? requested.value.values.closeMs : P.defaultSettings.closeMs,
    async open(l) {
      startedAt = clock.sample().monoMs;
      if (!boot.ok) return boot;
      if (!captured.ok) return captured;
      if (!requested.ok) return requested;
      const options = captured.value;
      const storeId = ids.newId();
      if (!storeId.ok) return storeId;
      const opened = open(options, clock, bootId, storeId.value);
      if (!opened.ok) return opened;
      const db = opened.value;
      const owned = l.own('storage', async () => (kernel ? kernel.persistence.close(ready) : db.close()));
      if (!owned.ok) {
        await db.close();
        return owned;
      }
      const resolved = safe(() => {
        requireThat(db.info.bootId === bootId, 'CONFLICT');
        const previous = take(db.atomic(false, (rows) => P.ok(rows.get('meta', 'config'))));
        const config = take(
          configuration.resolveConfig(
            options.host,
            options.instance,
            previous === undefined ? undefined : checked('ConfigSnapshot', JSON.parse(previous)),
          ),
        );
        return config;
      });
      if (!resolved.ok) return resolved;
      if (selected) {
        // Do not load the platform isolation adapter in the default profile.
        const { openExecution } = await import('@omnioperator/execution');
        const opened = await openExecution(
          selected.plan,
          bootId,
          resolved.value.digest,
          () => {
            const sample = clock.sample();
            return sample.trusted ? sample.wallMs : Number.NaN;
          },
          (proof, space, target, revision) => confirmedRelease(db, proof, space, target, revision),
        );
        if (!opened.ok) return opened;
        const execution = opened.value;
        const added = l.own('sandbox', () => execution.close());
        if (!added.ok) {
          await execution.close();
          return added;
        }
        options.backend = execution.binding;
        options.definitions = [execution.definition];
        selected.ready(execution.descriptor);
      }
      return safe(() => {
        const k = wire(
          options,
          clock,
          ids,
          db,
          resolved.value,
          selected ? 'isolated' : 'mock',
          selected?.renewed,
          coordination,
        );
        kernel = k;
        take(
          l.own('coordination-watch', () => {
            k.stopCoordinationWatch();
            return Promise.resolve(P.ok(undefined));
          }),
        );
        take(l.own('diagnostics', () => k.diagnostics.close()));
        take(k.recovery.preflight());
        if (coordination) take(checkCoordination(k, coordination));
        take(k.persistence.begin(options.reconcile));
        if (options.definitions?.length) {
          const defs = options.definitions;
          take(
            k.c.run(true, (t) =>
              k.e.registry.register(
                t,
                system,
                'kernel',
                defs,
                hash(
                  'provider.v1',
                  defs.map((d) => d.declaration),
                ),
                true,
              ),
            ),
          );
        }
      });
    },
    async recover() {
      const k = kernel;
      if (!k) return P.fail('CLOSED');
      const recovered = await k.recovery.recover(k.c.db);
      if (!recovered.ok) return recovered;
      report = recovered.value;
      const inactive = await k.plugins.shutdown(true);
      if (!inactive.ok) return inactive;
      const swept = k.c.run(true, (t) => {
        k.messages.sweep(t);
        requireThat(!k.c.locked, 'BLOCKED');
      });
      if (!swept.ok) return swept;
      return safe(() => {
        take(life.own('plugins', () => k.plugins.shutdown()));
        take(
          life.own('execution', async () => {
            if (k.e.running.size) await k.e.idle();
            const occupied = k.c.run(false, (t) =>
              t.list<Occupancy>('occupied').filter((o) => !o.proof && o.lease.bootId === bootId),
            );
            if (!occupied.ok) return occupied;
            for (const item of occupied.value) await k.recovery.inspect(item.lease.operationId);
            const unsafe = k.c.run(false, (t) =>
              t.list<Occupancy>('occupied').some((o) => !o.proof && o.lease.bootId === bootId),
            );
            if (!unsafe.ok) return unsafe;
            if (unsafe.value) return P.fail('BUSY');
            k.e.close();
            return P.ok(undefined);
          }),
        );
      });
    },
    ready() {
      const k = kernel;
      if (!k) return;
      k.c.admitting = true;
      ready = true;
      k.sample('startup_ms', clock.sample().monoMs - startedAt);
      k.sample('residual', 0);
      k.c.hooks.diagnostic('k01', 'startup');
      const queue = k.c.run(false, (t) => k.e.journal.pending(t));
      if (!queue.ok) {
        k.c.block();
        return;
      }
      for (const p of queue.value) k.e.changed(p.op.id);
    },
    drain() {
      if (!kernel) return;
      const k = kernel;
      k.c.admitting = false;
      if (ready && !k.c.locked) k.e.stopAll('shutdown');
      k.e.events.drop();
    },
    stats: () => kernel?.stats() ?? { admitting: false, active: 0, blocked: 0 },
  });
  return Object.freeze({
    start: () => life.start(),
    health: () => life.health(),
    async close(budget?: number) {
      const result = await life.close(budget);
      if (result.ok) kernel?.sample('residual', result.value.residual.length);
      return result;
    },
    management: (): P.Result<Management> =>
      ready && kernel?.c.admitting ? P.ok(kernel.control) : P.fail('CLOSED'),
    recovery: (): P.Result<P.RecoveryReport> => (report ? P.ok({ ...report }) : P.fail('CLOSED')),
  } satisfies Kernel);
}
