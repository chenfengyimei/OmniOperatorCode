import { requireThat } from '@omnioperator/product-core';
import type { MainQueryToolName } from './agent-capabilities.js';
import { externalQuery } from './external-query.js';
import type { ExternalAccess } from './external-records.js';
import type { MainRecords, SuperRecords } from './main-records.js';
import { sessionPage } from './main-session-page.js';
import type { FitsPage } from './query-page.js';

type Manage = (command: Record<string, unknown>) => unknown;

// Never turn an arbitrary model-supplied tool name into a journal event.
const events: Record<MainQueryToolName, string> = {
  list_external_events: 'main.external-events',
  list_external_sources: 'main.external-sources',
  manage_external_source: 'main.external-manage',
  delegate_external_source: 'main.external-delegate',
  list_super_sessions: 'main.supers',
  get_super_records: 'main.requests',
  list_worker_sessions: 'main.sessions',
  get_worker_records: 'main.records',
  get_worker_activity: 'main.activity',
  list_worker_attention: 'main.attention',
  get_worker_checks: 'main.checks',
};
const queryEvents = new Set(Object.values(events));
export function isMainQueryEvent(kind: string) {
  return queryEvents.has(kind);
}
export function queryEvent(name: string) {
  requireThat(Object.hasOwn(events, name), 'DENIED');
  return events[name as keyof typeof events];
}
export { offeredQueries } from './main-query-tools.js';

export function queryRecords(
  records: MainRecords,
  name: string,
  raw: string,
  supers: SuperRecords = [],
  external?: ExternalAccess,
  manage?: Manage,
  fits?: FitsPage,
) {
  requireThat(name !== 'delegate_external_source', 'DENIED');
  const args = JSON.parse(raw);
  if (name === 'manage_external_source') {
    requireThat(
      external &&
        manage &&
        args &&
        typeof args === 'object' &&
        !Array.isArray(args) &&
        Object.keys(args).every((k) =>
          [
            'operation',
            'source',
            'provider',
            'name',
            'revision',
            'session',
            'kind',
            'adapter',
            'path',
            'description',
            'worker',
            'task',
            'schedule',
            'url',
            'event',
            'taskOperation',
          ].includes(k),
        ),
      'DENIED',
    );
    return manage(args);
  }
  if (name === 'list_external_events' || name === 'list_external_sources') {
    requireThat(args && typeof args === 'object' && !Array.isArray(args), 'DENIED');
    return externalQuery(external, name, args, fits);
  }
  requireThat(Object.hasOwn(events, name), 'DENIED');
  return sessionPage(records, supers, name, args, fits);
}
