import type { Reconcile } from '@omnioperator/contracts';
import * as P from '@omnioperator/protocols';
import { type Context, checked, requireThat, safe } from '@omnioperator/core';
export const system: P.Subject = Object.freeze({ spaceId: 'system', principalId: 'kernel' });
type Marker = { bootId: string; clean: boolean };
export type { Reconcile } from '@omnioperator/contracts';
export class Persistence {
  readonly c: Context;
  #begun = false;
  constructor(c: Context) {
    this.c = c;
  }
  begin(reconcile?: Reconcile) {
    const dirty = this.c.run(true, (t) => {
      requireThat(!this.c.timeLost, 'BLOCKED');
      const previous = t.get<Marker>('meta', 'run');
      if (previous)
        requireThat(
          typeof previous.clean === 'boolean' &&
            P.validate('Id', previous.bootId).ok &&
            t.get('boot', previous.bootId) === true,
          'BLOCKED',
        );
      requireThat(previous || t.rows.sequence === 1, 'BLOCKED');
      requireThat(!previous || previous.bootId !== this.c.boot, 'CONFLICT');
      t.insert('boot', this.c.boot, true);
      t.set('meta', 'run', { bootId: this.c.boot, clean: false });
      const objectId = this.c.db.info.storeId;
      this.c.hooks.audit(t, 'system', {
        actor: system,
        action: previous ? 'recover' : 'migrate',
        objectId,
        decision: 'record',
      });
      return previous?.clean === false;
    });
    if (!dirty.ok) return dirty;
    const grants = this.c.run(false, (t) =>
      t
        .list<P.Grant>('grant')
        .map((g) => checked('Grant', g))
        .filter((g) => g.status === 'active'),
    );
    if (!grants.ok) return grants;
    const trusted = new Set<string>();
    if (dirty.value && reconcile)
      for (const grant of grants.value) {
        const result = safe(() => reconcile(checked('Grant', grant)));
        if (result.ok && result.value === true) trusted.add(grant.id);
      }
    const restored = this.c.run(true, (t) => {
      const config = this.c.ports.config;
      t.set('meta', 'config', config);
      this.c.hooks.audit(t, 'system', {
        actor: system,
        action: 'config',
        decision: 'record',
        proof: config.digest,
      });
      for (const grant of grants.value) {
        this.c.limit(t, grant.id, grant.until);
        if (!dirty.value) continue;
        const allowed = trusted.has(grant.id) && grant.until > t.now;
        if (!allowed) t.set('grant', grant.id, { ...grant, status: 'revoked' });
        this.c.hooks.audit(t, grant.subject.spaceId, {
          actor: { ...system, spaceId: grant.subject.spaceId },
          action: 'recover',
          grantId: grant.id,
          decision: allowed ? 'allow' : 'deny',
        });
      }
    });
    this.#begun = restored.ok;
    return restored;
  }
  async close(clean: boolean): P.Reply<void> {
    let failure: P.Result<void> | undefined;
    if (clean && this.#begun && !this.c.locked) {
      failure = this.c.run(true, (t) => {
        requireThat(!this.c.locked && t.need<Marker>('meta', 'run').bootId === this.c.boot, 'BLOCKED');
        t.set('meta', 'run', { bootId: this.c.boot, clean: true });
      });
      if (!failure.ok) return failure;
    }
    return this.c.db.close();
  }
}
