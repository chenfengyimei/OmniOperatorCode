import * as P from '@omnioperator/protocols';
import type { Entry } from '@omnioperator/contracts';
import { type Context, type Unit, checked, requireThat, safe } from '@omnioperator/core';

export class AuditLog {
  readonly c: Context;
  constructor(c: Context) {
    this.c = c;
  }
  append(t: Unit, space: string, entry: Entry) {
    const result = safe(() => {
      const audit = checked('Audit', {
        ...entry,
        id: this.c.unique(t),
        bootId: this.c.boot,
        sequence: t.rows.sequence,
        ordinal: t.ordinal++,
        at: t.now,
        traceId: t.trace,
      });
      const key = String(audit.sequence).padStart(16, '0') + '.' + String(audit.ordinal).padStart(16, '0');
      t.insert('audit', key, { space, audit });
      return audit;
    });
    requireThat(result.ok, 'AUDIT');
    return result.value;
  }
  async listAudit(admin: P.Admin<'audit'>, spaceId: string, limit: number, cursor?: P.Cursor) {
    return this.c.run(true, (t) => {
      const actor = this.c.admin('audit', admin, spaceId);
      requireThat(checked('Pos', limit) <= 100);
      const start = cursor === undefined ? undefined : checked('Cursor', cursor);
      const ceiling = start?.ceiling ?? t.rows.sequence - 1;
      requireThat(ceiling < t.rows.sequence);
      const page: P.AuditPage = { items: [] };
      for (const { audit: a, space } of t.list<{ audit: P.Audit; space: string }>('audit')) {
        if (a.sequence > ceiling) break;
        if (space !== spaceId || (!a.actor && spaceId !== 'system')) continue;
        if (
          start &&
          (a.sequence < start.sequence || (a.sequence === start.sequence && a.ordinal <= start.ordinal))
        )
          continue;
        const last = page.items.at(-1);
        if (
          last &&
          (page.items.length >= limit ||
            !P.canonicalize({
              items: [...page.items, a],
              next: { sequence: a.sequence, ordinal: a.ordinal, ceiling },
            }).ok)
        ) {
          page.next = { sequence: last.sequence, ordinal: last.ordinal, ceiling };
          break;
        }
        page.items.push(a);
      }
      this.append(t, spaceId, { actor, action: 'access', decision: 'allow' });
      return checked('AuditPage', page);
    });
  }
}
