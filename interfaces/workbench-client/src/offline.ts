import type { OfflineProject } from '@omnioperator/protocols/app-host-v1';
import type { LayoutView, ThreadPage, WebCommand } from '@omnioperator/wb-contracts';
import type { Channel } from './channel.js';
export type { OfflineProject };

export interface HistoryCache {
  remember(projection: OfflineProject): Promise<void>;
  clear(): Promise<void>;
}
const text = (value: string) => (value.length > 16384 ? value.slice(0, 16383) + '…' : value);

// Observe acknowledged projections without changing the underlying request's
// promise, retry policy or acceptance classification.
export function observeHistory(channel: Channel, cache: HistoryCache): Channel {
  if (!channel.direct) return channel;
  let active = 0;
  const clear = () => void cache.clear().catch(() => {});
  return {
    ...channel,
    lock() {
      active++;
      clear();
      return channel.lock();
    },
    close(leaving) {
      active++;
      channel.close(leaving);
    },
    async bind(project) {
      const serial = ++active;
      const binding = await channel.bind(project);
      const { generation } = binding;
      let groups: string[][] = [];
      let epoch = 0;
      const record = (body: WebCommand, value: unknown) => {
        if (serial !== active) return;
        const view: OfflineProject = {
          project: project.id,
          name: project.name,
          trust: project.trust,
          generation,
          groups,
          threads: [],
        };
        if (body.action === 'layout' || body.action === 'setLayout') {
          const layout = value as LayoutView;
          if (
            layout.project !== project.id ||
            layout.trust !== project.trust ||
            layout.generation !== generation
          )
            return;
          groups = layout.layout?.groups.map((group) => group.tabs.map((tab) => tab.page)) ?? [['chat']];
          view.groups = groups;
        } else if (body.action === 'thread') {
          const { current, items } = value as ThreadPage;
          if (current.id !== body.session || current.project !== project.id) return;
          const turns = items
            .filter((row) => row.session === body.session && row.state === 'completed')
            .map((row) => ({
              id: row.id,
              created: row.created,
              input: text(row.input),
              answer: text(row.answer),
            }));
          if (!turns.length) return;
          view.threads = [{ id: current.id, title: current.title.slice(0, 256), turns }];
        } else return;
        void cache.remember(view).catch(() => {});
      };
      return {
        ...binding,
        request<T>(body: WebCommand, signal?: AbortSignal) {
          if (body.action === 'change' && body.state === 'clear') {
            epoch++;
            clear();
          }
          const started = epoch;
          const result = binding.request<T>(body, signal);
          void result
            .then((value) => {
              if (epoch === started) record(body, value);
            })
            .catch(() => {});
          return result;
        },
      };
    },
  };
}
