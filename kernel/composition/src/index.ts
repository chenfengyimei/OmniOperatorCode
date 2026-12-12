import * as P from '@omnioperator/protocols';
import type {
  AdminMap,
  AdminRole,
  BackendBinding,
  Database,
  Definition,
  Pending,
  Principal,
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
  type Reconcile,
  type TrustedPlugin,
  type Verification,
} from '@omnioperator/services';
import { bindClient, type Client } from '@omnioperator/sdk';
import { LocalPaths, SystemClock, residentBytes, systemIds } from '@omnioperator/platform';
import { openMemory, openSQLite } from '@omnioperator/storage';
import { Diagnostics, type Sink } from '@omnioperator/diagnostics';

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
function open(options: Options, clock: P.Clock, bootId: string, storeId: string): P.Result<Database> {
  const storage = options.storage;
  if (storage.kind === 'memory') return openMemory(clock, bootId, storeId);
  if (storage.kind === 'adapter') return storage.open(clock, bootId, storeId);
  if (storage.kind !== 'sqlite') return P.fail('INVALID');
  const paths = new LocalPaths();
  return safe(() => {
    const root = take(paths.open(storage.directory));
    const path = take(paths.path(take(paths.resolveLocal(root, ['kernel.db']))));
    return take(openSQLite(path, clock, bootId, storeId));
  });
}
function wire(options: Options, clock: P.Clock, ids: P.IdSource, db: Database, config: P.ConfigSnapshot) {
  const hooks: Hooks = {
    audit: (t, space, entry) => log.append(t, space, entry),
    attach: (t, op) => tasks.attach(t, op),
    settle: (t, op, resolution) => tasks.settle(t, op, resolution),
    checkpoint: (t, p) => recovery.checkpoint(t, p),
    openReview: (t, p) => recovery.openReview(t, p),
    late: (t, p, outcome) => recovery.late(t, p, outcome),
    blocked: (t, space, target) => resources.blocked(t, space, target),
    claim: (t, p) => resources.claim(t, p),
    validLease: (t, lease) => resources.validLease(t, lease),
    renew: (t, p) => resources.renew(t, p),
    fence: (t, p) => resources.fence(t, p),
    clear: (t, p, proof) => resources.clear(t, p, proof),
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
    ...(options.backend ? { backend: options.backend } : {}),
  });
  const e = new Engine(c),
    log = new AuditLog(c),
    resources = new Resources(c),
    tasks = new Tasks(e),
    messages = new Messages(e);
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
  const control = Object.freeze({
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
  });
  return { c, e, control, stats, plugins, recovery, persistence, messages, sample, diagnostics };
}
export type Management = ReturnType<typeof wire>['control'];

// This factory belongs to the trusted host. Hand out only the client produced by connect().
export function createKernel(options: Options) {
  const clock = options.clock ?? new SystemClock(),
    ids = options.ids ?? systemIds;
  const boot = ids.newId();
  const bootId = boot.ok ? boot.value : 'unavailable';
  const requested = configuration.resolveConfig(options.host, options.instance);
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
      if (!requested.ok) return requested;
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
      return safe(() => {
        requireThat(db.info.bootId === bootId, 'CONFLICT');
        const previous = take(db.atomic(false, (rows) => P.ok(rows.get('meta', 'config'))));
        const config = take(
          configuration.resolveConfig(
            options.host,
            options.instance,
            previous === undefined ? undefined : checked('ConfigSnapshot', JSON.parse(previous)),
          ),
        );
        const k = wire(options, clock, ids, db, config);
        kernel = k;
        take(l.own('diagnostics', () => k.diagnostics.close()));
        take(k.recovery.preflight());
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
  });
}
