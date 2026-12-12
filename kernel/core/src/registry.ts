import * as P from '@omnioperator/protocols';
import type { Definition, Validator } from '@omnioperator/contracts';
import { type Context, type Unit, checked, hash, key, requireThat, take } from './context.js';
import type { Gateway } from './security.js';

type Registration = { cap: P.Capability; content: string; removed: boolean };
const slot = (ref: Pick<P.CapabilityRef, 'name' | 'version'>) => key(ref.name, ref.version);
function descending(a: P.Capability, b: P.Capability) {
  const left = a.ref.version.split('.').map(Number),
    right = b.ref.version.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (right[i] ?? 0) - (left[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
export class Registry {
  readonly c: Context;
  readonly auth: Gateway;
  #validators = new Map<string, Validator>();
  constructor(c: Context, auth: Gateway) {
    this.c = c;
    this.auth = auth;
    auth.active = (t, ref) => !!this.current(t, ref);
  }
  register(
    t: Unit,
    actor: P.Subject,
    provider: string,
    defs: readonly Definition[],
    providerDigest: string,
    restoring = false,
  ) {
    checked('Digest', providerDigest);
    checked('Id', provider);
    requireThat(defs.length > 0 && defs.length <= 64);
    const entries = t.list<Registration>('registry').filter((r) => !r.removed);
    const seen = new Set<string>();
    return defs.map(({ declaration, validator }) => {
      const d = checked('Declaration', declaration);
      const content = provider === 'kernel' ? hash('builtin.v1', d) : providerDigest;
      requireThat(provider === 'kernel' || !d.name.startsWith('kernel.'), 'DENIED');
      requireThat(
        validator &&
          validator.input === d.input &&
          validator.output === d.output &&
          typeof validator.accepts === 'function' &&
          typeof validator.returns === 'function',
      );
      const id = slot(d);
      requireThat(!seen.has(id) && !this.#validators.has(id), 'CONFLICT');
      seen.add(id);
      const prev = t.get<Registration>('registry', id);
      const reuse = prev && !prev.removed;
      if (prev) {
        requireThat(
          prev.content === content &&
            prev.cap.providerId === provider &&
            hash('declaration', prev.cap.definition) === hash('declaration', d),
          'CONFLICT',
        );
        requireThat(!reuse || (restoring && prev.cap.state === 'active'), 'CONFLICT');
      }
      requireThat(reuse || entries.filter((r) => r.cap.ref.name === d.name).length < 16, 'LIMIT');
      const generation = (prev?.cap.ref.generation ?? 0) + (reuse ? 0 : 1);
      requireThat(Number.isSafeInteger(generation), 'LIMIT');
      const cap = checked('Capability', {
        ref: { name: d.name, version: d.version, generation },
        providerId: provider,
        definition: d,
        state: 'active',
      });
      const item = { cap, content, removed: false };
      if (!reuse) entries.push(item);
      t.set('registry', id, item);
      this.c.hooks.audit(t, actor.spaceId, {
        actor,
        action: 'plugin',
        decision: 'allow',
        objectId: provider,
        capability: cap.ref,
        proof: content,
      });
      t.after.push(() => this.#validators.set(id, validator));
      return cap;
    });
  }
  change(t: Unit, actor: P.Subject, provider: string, remove: boolean) {
    for (const r of t.list<Registration>('registry')) {
      if (r.removed || r.cap.providerId !== provider) continue;
      take(P.transition('p06', r.cap.state, remove ? 'removed' : 'draining'));
      if (remove) r.removed = true;
      else r.cap.state = 'draining';
      const id = slot(r.cap.ref);
      t.set('registry', id, r);
      t.after.push(() => this.#validators.delete(id));
      this.c.hooks.audit(t, actor.spaceId, {
        actor,
        action: 'plugin',
        decision: 'record',
        objectId: provider,
        capability: r.cap.ref,
      });
    }
  }
  current(t: Unit, ref: P.CapabilityRef) {
    const record = t.get<Registration>('registry', slot(ref));
    if (!record || record.removed || record.cap.state !== 'active' || !P.sameCapability(record.cap.ref, ref))
      return;
    const validator = this.#validators.get(slot(ref));
    return validator ? { cap: record.cap, validator } : undefined;
  }
  resolve(t: Unit, ref: P.CapabilityRef) {
    const item = this.current(t, ref);
    requireThat(item, 'STALE');
    return item;
  }
  async discover(h: P.Handle, name: string, targetId: string) {
    return this.auth.withUser(h, false, (t, b) => {
      checked('CapabilityName', name);
      checked('Id', targetId);
      const grants = t.list<P.Grant>('grant');
      return t
        .list<Registration>('registry')
        .map((x) => x.cap)
        .filter(
          (cap) =>
            cap.ref.name === name &&
            grants.some((g) =>
              this.auth.allows(t, b, g, { action: 'invoke', targetId, capability: cap.ref }),
            ),
        )
        .sort(descending);
    });
  }
}
