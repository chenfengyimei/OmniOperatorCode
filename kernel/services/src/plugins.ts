import * as P from '@omnioperator/protocols';
import type { Pending, TrustedPlugin } from '@omnioperator/contracts';
import {
  CleanupStack,
  type Engine,
  type Unit,
  checked,
  hash,
  owner,
  requireThat,
  safe,
  take,
} from '@omnioperator/core';
import type { Occupancy } from './resources.js';

export type { TrustedPlugin } from '@omnioperator/contracts';
type RecordEntry = {
  manifest: P.Manifest;
  actor: P.Subject;
  subject: P.Subject;
  state: Exclude<P.PluginState, 'absent'>;
  published: boolean;
};
type Session = { stack: CleanupStack; initializing: boolean; handle: P.Handle };
export class Plugins implements P.Plugins {
  readonly e: Engine;
  readonly sources: Map<string, TrustedPlugin>;
  #sessions = new Map<string, Session>();
  #unloads = new Map<string, { spaceId: string; result: P.Reply<P.PluginView> }>();
  constructor(e: Engine, sources: readonly TrustedPlugin[]) {
    this.e = e;
    this.sources = new Map();
    e.auth.restrict = (t, g) => {
      const id = t.get<string>('plugin-user', owner(g.subject));
      if (!id) return;
      const entry = t.need<RecordEntry>('plugin', id, 'DENIED');
      requireThat(
        entry.state === 'active' &&
          P.sameSubject(entry.subject, g.subject) &&
          (!g.capability || entry.manifest.requested.includes(g.capability.name)),
        'DENIED',
      );
    };
    for (const source of sources) {
      const manifest = checked('Manifest', source.manifest);
      requireThat(manifest.id !== 'kernel' && !this.sources.has(manifest.id), 'CONFLICT');
      requireThat(
        source.validators.length === manifest.capabilities.length && typeof source.factory === 'function',
      );
      this.sources.set(manifest.id, { ...source, manifest, validators: [...source.validators] });
    }
  }
  #record(t: Unit, entry: RecordEntry, next: P.PluginState) {
    const id = entry.manifest.id;
    take(P.transition('p16', t.get<RecordEntry>('plugin', id)?.state ?? 'absent', next));
    if (next === 'absent') t.rows.remove('plugin', id);
    else {
      entry.state = next;
      t.set('plugin', id, entry);
    }
    this.e.c.hooks.audit(t, entry.actor.spaceId, {
      actor: entry.actor,
      action: 'plugin',
      decision: 'record',
      objectId: id,
      proof: hash('plugin.v1', entry.manifest),
    });
  }
  #view(record: RecordEntry, residual: string[] = [], state: P.PluginState = record.state) {
    return checked('PluginView', {
      id: record.manifest.id,
      version: record.manifest.version,
      state,
      residual,
    });
  }
  #stage(t: Unit, admin: P.Admin<'plugin'>, input: P.Manifest, factory: P.PluginFactory) {
    const actor = this.e.c.admin('plugin', admin);
    const manifest = checked('Manifest', input),
      id = manifest.id;
    const source = this.sources.get(id);
    requireThat(
      source &&
        source.factory === factory &&
        source.spaceId === actor.spaceId &&
        hash('plugin.v1', manifest) === hash('plugin.v1', source.manifest),
      'DENIED',
    );
    requireThat(!t.get('plugin', id), 'CONFLICT');
    for (const dep of manifest.dependencies) {
      const prior = t.get<RecordEntry>('plugin', dep.id);
      requireThat(
        prior?.state === 'active' &&
          prior.manifest.version === dep.version &&
          prior.actor.spaceId === actor.spaceId,
        'VERSION',
      );
    }
    for (const cap of manifest.capabilities) {
      const conflict = t.get<{ removed: boolean }>('registry', JSON.stringify([cap.name, cap.version]));
      requireThat(!conflict || conflict.removed, 'CONFLICT');
    }
    const subject = { spaceId: actor.spaceId, principalId: this.e.c.unique(t) };
    t.insert('plugin-user', owner(subject), id);
    const handle = this.e.auth.create(t, actor, subject, t.now + 86400000);
    const record: RecordEntry = { manifest, actor, subject, state: 'staging', published: false };
    this.#record(t, record, 'staging');
    t.after.push(() => this.#unloads.delete(id));
    return { handle, record, source };
  }
  async activate(
    admin: P.Admin<'plugin'>,
    manifest: P.Manifest,
    factory: P.PluginFactory,
  ): P.Reply<P.PluginView> {
    const stage = this.e.c.access(true, (t) => this.#stage(t, admin, manifest, factory));
    if (!stage.ok) return stage;
    const { handle, record, source } = stage.value,
      id = record.manifest.id;
    const session: Session = { stack: new CleanupStack(), initializing: true, handle };
    this.#sessions.set(id, session);
    const declarations: P.Declaration[] = [];
    let invalid = false;
    const scope: P.PluginScope = {
      handle,
      declare: (def) =>
        safe(() => {
          requireThat(session.initializing, 'CLOSED');
          const next = P.validate('Declaration', def);
          if (!next.ok || declarations.length >= 64) {
            invalid = true;
            return take(P.fail('INVALID'));
          }
          declarations.push(next.value);
        }),
      own: (name, fn) => {
        if (!session.initializing) return P.fail('CLOSED');
        const owned = session.stack.own(name, fn);
        if (!owned.ok) invalid = true;
        return owned;
      },
    };
    let init: P.Result<void>;
    try {
      init = await factory(Object.freeze(scope));
    } catch {
      init = P.fail('INTERNAL');
    }
    session.initializing = false;
    const activation = this.e.c.access(true, (t) => {
      requireThat(init?.ok === true && !invalid, 'INVALID');
      requireThat(
        hash('declarations', declarations) === hash('declarations', record.manifest.capabilities),
        'CONFLICT',
      );
      const defs = declarations.map((declaration, i) => {
        const validator = source.validators[i];
        requireThat(validator);
        return { declaration, validator };
      });
      this.e.registry.register(t, record.actor, id, defs, record.manifest.content);
      record.published = true;
      this.#record(t, record, 'active');
      return this.#view(record);
    });
    if (!activation.ok) await this.#disable(id, record.actor);
    return activation;
  }
  #drain(t: Unit, id: string, actor: P.Subject) {
    const entry = t.need<RecordEntry>('plugin', id);
    requireThat(actor.spaceId === entry.actor.spaceId, 'DENIED');
    if (entry.state === 'disabled' || entry.state === 'draining') return entry;
    for (const other of t.list<RecordEntry>('plugin')) {
      if (['active', 'staging'].includes(other.state))
        requireThat(!other.manifest.dependencies.some((d) => d.id === id), 'BLOCKED');
    }
    this.#record(t, entry, 'draining');
    if (entry.published) this.e.registry.change(t, actor, id, false);
    this.e.auth.invalidateIn(t, actor, entry.subject, this.e.auth.epoch(t, entry.subject));
    if (entry.published)
      for (const grant of t.list<P.Grant>('grant')) {
        const cap = grant.capability;
        if (
          cap &&
          entry.manifest.capabilities.some((d) => d.name === cap.name && d.version === cap.version)
        ) {
          this.e.auth.revokeIn(t, { ...actor, spaceId: grant.subject.spaceId }, grant);
        }
      }
    return entry;
  }
  async #disable(id: string, actor: P.Subject): P.Reply<P.PluginView> {
    const session = this.#sessions.get(id);
    if (session?.initializing) return P.fail('BUSY');
    const result = this.e.c.run(true, (t) => {
      const entry = this.#drain(t, id, actor);
      const busy = t.list<Occupancy>('occupied').some((item) => {
        const op = t.need<Pending>('operation', item.lease.operationId).op;
        return (
          P.sameSubject(op.subject, entry.subject) ||
          (entry.published &&
            entry.manifest.capabilities.some(
              (d) => d.name === op.request.capability.name && d.version === op.request.capability.version,
            ))
        );
      });
      return { entry, busy };
    });
    if (!result.ok) return result;
    const { entry, busy } = result.value;
    if (entry.state === 'disabled') return P.ok(this.#view(entry));
    if (busy) return P.ok(this.#view(entry, ['execution']));
    if (session) {
      await session.stack.drain();
      if (session.stack.residual.length) return P.ok(this.#view(entry, session.stack.residual));
    }
    return this.e.c.run(true, (t) => {
      const current = t.need<RecordEntry>('plugin', id);
      requireThat(P.sameSubject(entry.subject, current.subject), 'STALE');
      if (current.state !== 'disabled') {
        requireThat(current.state === 'draining', 'STALE');
        if (current.published) this.e.registry.change(t, actor, id, true);
        this.#record(t, current, 'disabled');
      }
      return this.#view(current);
    });
  }
  async disable(admin: P.Admin<'plugin'>, id: string) {
    const actor = safe(() => this.e.c.admin('plugin', admin));
    if (!actor.ok) return actor;
    return this.#disable(id, actor.value);
  }
  binding(admin: P.Admin<'plugin'>, id: string) {
    return this.e.c.access(true, (t) => {
      const actor = this.e.c.admin('plugin', admin);
      const entry = t.need<RecordEntry>('plugin', checked('Id', id), 'DENIED');
      const session = this.#sessions.get(id);
      requireThat(entry.actor.spaceId === actor.spaceId && entry.state === 'active' && session, 'DENIED');
      const { subject } = this.e.auth.identity(t, session.handle);
      this.e.c.hooks.audit(t, actor.spaceId, { actor, action: 'access', decision: 'allow', objectId: id });
      return { subject, handle: session.handle };
    });
  }
  async unload(admin: P.Admin<'plugin'>, id: string): P.Reply<P.PluginView> {
    // Authorize each caller independently, including callers joining an existing cleanup.
    const allowed = this.e.c.access(false, (t) => {
      const actor = this.e.c.admin('plugin', admin);
      const pending = this.#unloads.get(checked('Id', id));
      if (pending) {
        requireThat(pending.spaceId === actor.spaceId, 'DENIED');
        return { pending };
      }
      const entry = t.need<RecordEntry>('plugin', id);
      requireThat(entry.actor.spaceId === actor.spaceId, 'DENIED');
      return { entry, actor };
    });
    if (!allowed.ok) return allowed;
    const { pending, entry, actor } = allowed.value;
    const job = pending ?? { spaceId: actor.spaceId, result: this.#remove(id, actor, entry.subject) };
    if (!pending) this.#unloads.set(id, job);
    const result = await job.result;
    // Retain only completed removals until the next generation, never failures or residuals.
    if ((!result.ok || result.value.state !== 'absent') && this.#unloads.get(id) === job)
      this.#unloads.delete(id);
    return result.ok
      ? P.validate('PluginView', result.value)
      : P.fail(result.error.code, result.error.traceId);
  }
  async #remove(id: string, actor: P.Subject, subject: P.Subject): P.Reply<P.PluginView> {
    const result = await this.#disable(id, actor);
    if (!result.ok || result.value.state !== 'disabled') return result;
    return this.e.c.run(true, (t) => {
      const current = t.need<RecordEntry>('plugin', id);
      requireThat(P.sameSubject(subject, current.subject) && current.state === 'disabled', 'STALE');
      this.#record(t, current, 'absent');
      t.after.push(() => this.#sessions.delete(id));
      return this.#view(current, [], 'absent');
    });
  }
  async shutdown(recovering = false): P.Reply<void> {
    const entries = this.e.c.run(false, (t) => t.list<RecordEntry>('plugin'));
    if (!entries.ok) return entries;
    const active = entries.value.filter((p) => p.state !== 'disabled');
    while (active.length) {
      const i = active.findIndex(
        (e) => !active.some((p) => p.manifest.dependencies.some((d) => d.id === e.manifest.id)),
      );
      const item = active.splice(i, 1)[0];
      if (i < 0 || !item) return P.fail('BLOCKED');
      const result = await this.#disable(item.manifest.id, item.actor);
      if (!result.ok) return result;
      if (result.value.state !== 'disabled' && !recovering) return P.fail('BUSY');
    }
    return P.ok(undefined);
  }
}
