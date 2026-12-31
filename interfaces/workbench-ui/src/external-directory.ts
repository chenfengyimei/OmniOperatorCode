import type { ExternalRegistry, SessionDirectory } from '@omnioperator/wb-contracts';
import { channelName, type Source } from './external-source-editor.js';
import { categoryOf, type Category } from './external-filters.js';

export function eventDirectory(
  sources: Source[],
  registry: ExternalRegistry | undefined,
  directory: SessionDirectory | undefined,
  en: boolean,
) {
  const targets = [
    ...(directory?.sessions ?? [])
      .filter((c) => c.state === 'open' && c.family !== 'direct')
      .map((c) => ({ id: c.id, label: 'Super · ' + c.title })),
    ...(directory?.workers ?? [])
      .filter((w) => !w.recycled)
      .map((w) => ({ id: w.id, label: 'Worker · ' + w.title })),
    ...sources.flatMap((s) =>
      s.producer && !s.worker
        ? [{ id: s.producer, label: (en ? 'Report Worker · ' : '日报 Worker · ') + s.name }]
        : [],
    ),
  ];
  const labels = new Map(targets.map((t) => [t.id, t.label]));
  const title = (id: string) => labels.get(id) ?? id.slice(0, 8);
  const subscribers = new Map<string, ExternalRegistry['subscriptions']>();
  const names = new Map(sources.map((s) => [s.id, s.name]));
  const reportFeeds = new Map<string, string[]>();
  for (const row of registry?.subscriptions ?? []) {
    const group = subscribers.get(row.source) ?? [];
    group.push(row);
    subscribers.set(row.source, group);
    const name = names.get(row.source);
    if (row.session === row.worker && name) {
      const inputs = reportFeeds.get(row.session) ?? [];
      inputs.push(name);
      reportFeeds.set(row.session, inputs);
    }
  }
  const index = sources.map((s) => {
    const recipients = subscribers.get(s.id) ?? [];
    const text = [
      s.name,
      s.source,
      s.description,
      s.task,
      s.kind,
      s.adapter,
      s.path,
      s.url,
      ...channelName(s),
      ...recipients.map((r) => labels.get(r.worker ?? r.session)),
    ]
      .join(' ')
      .toLowerCase();
    const ids = [s.id, ...recipients.flatMap((r) => [r.worker, r.session])].join(' ').toLowerCase();
    const attention = !!s.issue && s.issue !== 'READING';
    const flags = {
      all: true,
      active: s.state === 'active' && !attention,
      attention,
      subscribed: recipients.length > 0,
    };
    return { s, recipients, text, ids, category: categoryOf(s), flags };
  });
  function filter(query: string, state: string, group: 'all' | Category, sort: string, session: string) {
    const terms = query.trim().toLowerCase().split(/\s+/);
    const counts = new Map<string, number>();
    const overview = { all: 0, active: 0, attention: 0, subscribed: 0 };
    const rows = index.filter(({ s, recipients, text, ids, category, flags }) => {
      // A short number in a source name should not match random UUID fragments.
      if (!terms.every((term) => text.includes(term) || (term.length >= 6 && ids.includes(term))))
        return false;
      // Summary shortcuts count matches within the current search and category.
      // The category tabs in turn count matches within the selected status.
      const included = group === 'all' || category === group;
      if (included) {
        overview.all++;
        if (flags.active) overview.active++;
        if (flags.attention) overview.attention++;
        if (flags.subscribed) overview.subscribed++;
      }
      if (state === 'mine') {
        if (!session || !recipients.some((r) => r.session === session || r.worker === session)) return false;
      } else if (state === 'none') {
        if (flags.subscribed) return false;
      } else if (state === 'paused') {
        if (s.state !== 'paused') return false;
      } else if (!Object.hasOwn(flags, state) || !flags[state as keyof typeof flags]) return false;
      for (const key of [category, 'all']) counts.set(key, (counts.get(key) ?? 0) + 1);
      return included;
    });
    if (sort === 'subscribers') rows.sort((a, b) => b.recipients.length - a.recipients.length);
    if (sort === 'name') {
      const collator = new Intl.Collator(en ? 'en' : 'zh-CN', { numeric: true, sensitivity: 'base' });
      rows.sort((a, b) => collator.compare(a.s.name, b.s.name));
    }
    return { visibleSources: rows.map(({ s }) => s), counts, overview };
  }
  return { targets, title, subscribers, reportFeeds, filter };
}
