import { useEffect, useMemo, useState } from 'react';
import type { Page, Tools } from './channel.js';
import { taskName } from './board/progress.js';
import { label } from './board/data.js';
import { Status } from './ui.js';

export type Task = {
  session: string | null;
  revision: number;
  dependencies: { goalRevision: number; planId: string; workstream: string; requires: string[] } | null;
  run: string;
  id: string;
  goalId: string;
  profile: string;
  generation: number;
  state: string;
};
export type View = Page<Task> & {
  workers: { id: string; run: string; state: string; generation: number; taskId: string; attempt: number }[];
  cases: unknown;
};

const limit = 512;

// Queue entries are never shared between runs. Only declared 'requires'
// edges contribute to a path. An absent record cannot establish readiness.
export function ancestors<T extends { id: string; run: string; dependencies: { requires: string[] } | null }>(
  items: T[],
  origin: { run: string; id: string },
) {
  const rows = new Map(items.filter((t) => t.run === origin.run).map((t) => [t.id, t]));
  const nodes: { id: string; distance: number; row: T | undefined }[] = [];
  const trail = new Map<string, string>();
  const pending = [{ id: origin.id, distance: 0 }];
  const seen = new Set([origin.id]);
  let incomplete = false;
  for (const step of pending) {
    const row = rows.get(step.id);
    nodes.push({ ...step, row });
    if (!row?.dependencies) {
      incomplete = true;
      continue;
    }
    for (const id of row.dependencies.requires) {
      if (seen.has(id)) continue;
      if (seen.size >= limit) {
        incomplete = true;
        break;
      }
      seen.add(id);
      trail.set(id, row.id);
      pending.push({ id, distance: step.distance + 1 });
    }
  }
  // Detect cycles separately from converging paths. A diamond is valid.
  const parents = new Map<string, string[]>();
  const count = new Map<string, number>();
  for (const { id, row } of nodes) {
    const deps = new Set(row?.dependencies?.requires.filter((d) => seen.has(d)));
    count.set(id, deps.size);
    for (const child of deps) {
      const edges = parents.get(child) ?? [];
      edges.push(id);
      parents.set(child, edges);
    }
  }
  const free = nodes.filter((n) => !count.get(n.id)).map((n) => n.id);
  for (const id of free) {
    for (const next of parents.get(id) ?? []) {
      const remains = (count.get(next) ?? 0) - 1;
      count.set(next, remains);
      if (!remains) free.push(next);
    }
  }
  return { nodes, incomplete, cycle: free.length !== nodes.length, trail };
}

export function Trace({
  origin,
  cursor,
  focus,
  request,
  en,
  close,
  choose,
}: {
  origin: Task;
  cursor: number;
  focus: string;
  request: Tools['request'];
  en: boolean;
  close: () => void;
  choose: (session: string) => void;
}) {
  const [rows, load] = useState<Task[]>();
  const [status, set] = useState<'loading' | 'partial' | 'conflict' | 'ready'>('loading');
  const [retry, increment] = useState(0);
  const [index, move] = useState(0);
  const [term, match] = useState('');
  const [id, select] = useState(focus);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry reissues only the bounded snapshot reads.
  useEffect(() => {
    let live = true;
    load(undefined);
    set('loading');
    async function read() {
      let after: number | null = 0;
      let initial: View | undefined;
      const items: Task[] = [];
      const known = new Set<string>();
      for (let i = 0; i < 16 && after !== null; i++) {
        const page: View = await request<View>({ action: 'organization', after });
        if (!live) return;
        initial ??= page;
        const end: number = after + page.items.length;
        if (
          page.cursor !== cursor ||
          page.cursor !== initial.cursor ||
          page.total !== initial.total ||
          end > page.total ||
          page.items.length > 32 ||
          page.next !== (end === page.total ? null : end) ||
          page.next === after
        )
          throw Error('CONFLICT');
        for (const row of page.items) {
          const ref = row.run + '/' + row.id;
          if (known.has(ref)) throw Error('CONFLICT');
          known.add(ref);
          items.push(row);
        }
        after = page.next;
      }
      const head = items.find((t) => t.run === origin.run && t.id === origin.id);
      if (head && (head.revision !== origin.revision || head.generation !== origin.generation))
        throw Error('CONFLICT');
      if (!head && after === null) throw Error('CONFLICT');
      // A selected task beyond the read cap must not be grafted onto a different snapshot.
      load(head ? items : []);
      set(after === null ? 'ready' : 'partial');
    }
    void read().catch(() => {
      if (live) set('conflict');
    });
    return () => {
      live = false;
    };
  }, [request, cursor, origin.id, origin.run, origin.revision, origin.generation, retry]);
  const graph = useMemo(() => ancestors(rows ?? [], origin), [rows, origin]);
  const names = new Map(
    graph.nodes.map(({ id, row }) => [
      id,
      row
        ? taskName(row.profile, en, row.dependencies?.workstream)
        : en
          ? 'Unknown prerequisite'
          : '未同步的前置任务',
    ]),
  );
  const visible = graph.nodes.filter((n) =>
    [names.get(n.id), label(n.row?.state, en)].some((v) =>
      v?.toLowerCase().includes(term.trim().toLowerCase()),
    ),
  );
  const selected = graph.nodes.find((n) => n.id === id);
  const path: string[] = [];
  if (selected) for (let step: string | undefined = id; step; step = graph.trail.get(step)) path.push(step);
  const n = 16;
  return (
    <section className="trace-view record" aria-label={en ? 'Task dependencies' : '任务依赖'}>
      <div className="bar">
        <b>{en ? 'Prerequisite paths' : '前置依赖路径'}</b>
        <span className="spacer" />
        <button type="button" onClick={close}>
          {en ? 'Back to list' : '返回任务列表'}
        </button>
      </div>
      <p className="muted">{taskName(origin.profile, en, origin.dependencies?.workstream)}</p>
      {status === 'loading' && <p role="status">{en ? 'Checking pages…' : '正在核对跨页数据…'}</p>}
      {status === 'conflict' && (
        <div role="alert" className="warning">
          {en ? 'Inconsistent or unavailable snapshot.' : '数据已变化或读取失败，未合并不同版本。'}
          <button
            type="button"
            onClick={() => {
              move(0);
              increment((v) => v + 1);
            }}
          >
            {en ? 'Reload' : '重新读取'}
          </button>
        </div>
      )}
      {rows && (
        <>
          {(graph.incomplete || status === 'partial') && (
            <p className="warning">
              {en
                ? 'Incomplete · up to 512 tasks. Missing edges do not imply readiness.'
                : '分析未完整 · 最多读取 512 项。缺少记录时无法判断是否就绪。'}
            </p>
          )}
          {graph.cycle && (
            <p role="alert" className="warning">
              {en ? 'Circular hard dependency. Check before continuing.' : '发现硬依赖环，请核查后再继续。'}
            </p>
          )}
          <div className="bar range-nav">
            <input
              autoComplete="off"
              aria-label="Search dependencies"
              type="search"
              value={term}
              placeholder={en ? 'Task or status' : '任务名称或状态'}
              onChange={(e) => {
                move(0);
                match(e.target.value);
              }}
            />
            <small>
              {visible.length} / {graph.nodes.length}
            </small>
            <button type="button" disabled={index === 0} onClick={() => move(index - n)}>
              {en ? 'Previous' : '上一页'}
            </button>
            <button type="button" disabled={index + n >= visible.length} onClick={() => move(index + n)}>
              {en ? 'Next' : '下一页'}
            </button>
          </div>
          <div className="trace-grid">
            <div>
              {visible.slice(index, index + n).map(({ id: ref, row, distance }) => (
                <button
                  className="trace-item"
                  key={ref}
                  type="button"
                  aria-pressed={id === ref}
                  onClick={() => select(ref)}
                >
                  <small>{distance ? '↳ ' + distance : '◎'}</small>
                  <span>{names.get(ref)}</span>
                  {row ? <Status state={row.state} en={en} /> : <small>{en ? 'Unknown' : '未回传'}</small>}
                </button>
              ))}
            </div>
            <div className="trace-info">
              {!selected ? (
                <p className="warning">{en ? 'No path in this snapshot.' : '当前快照中没有对应路径。'}</p>
              ) : (
                <>
                  <b data-task={id}>{names.get(id)}</b>
                  {selected.row && (
                    <>
                      <Status state={selected.row.state} en={en} />
                      {selected.row.session && (
                        <button
                          type="button"
                          onClick={() => {
                            if (selected.row?.session) choose(selected.row.session);
                          }}
                        >
                          {en ? 'Source conversation' : '来源会话'} ↗
                        </button>
                      )}
                    </>
                  )}
                  <h4>
                    {en ? 'Selected prerequisite → task' : '所选前置项 → 当前任务'} · {path.length - 1}
                  </h4>
                  <div className="chain">
                    {path.length > 12 && (
                      <small>
                        {en ? 'Showing endpoints' : '仅显示两端'} · {path.length - 12}{' '}
                        {en ? 'hidden' : '项已折叠'}
                      </small>
                    )}
                    {path.map((name, i) =>
                      path.length > 12 && i >= 6 && i < path.length - 6 ? null : (
                        <button key={name} type="button" onClick={() => select(name)}>
                          {i === path.length - 6 && path.length > 12 ? '… → ' : i ? '→ ' : ''}
                          {names.get(name)}
                        </button>
                      ),
                    )}
                  </div>
                  {selected.row?.dependencies && (
                    <>
                      <small>
                        {en ? 'Direct prerequisites' : '该项直接依赖'} ·{' '}
                        {selected.row.dependencies.requires.length}
                      </small>
                      <div className="chain">
                        {selected.row.dependencies.requires.map((req) => (
                          <button key={req} type="button" onClick={() => select(req)}>
                            {names.get(req) ?? (en ? 'Unavailable' : '未同步')}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
