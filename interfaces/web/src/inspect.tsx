import { useEffect, useState } from 'react';
import type { Anchor, ChangeAnchor, Page, Tools } from './channel.js';
import { key } from './channel.js';
import { Confirm, Detail, Empty, Icon, Status, short, when } from './ui.js';

type Item = { file: string; digest: string; size?: number; line?: number };
type Source = Page<string> &
  Item & { symbols: { name: string; line: number }[]; truncated: boolean; start: number };
function FileTree({
  items,
  selected,
  choose,
  prefix = '',
  flat,
}: {
  items: Item[];
  selected: Item | undefined;
  choose: (item: Item) => void;
  prefix?: string;
  flat: boolean;
}) {
  // Group only the authorized rows of the current page. Keep full host paths
  // for reads even where the label displays just the final component.
  const folders = new Map<string, Item[]>(),
    leaves: Item[] = [];
  for (const item of items) {
    const end = flat ? -1 : item.file.indexOf('/', prefix.length);
    if (end < 0) {
      leaves.push(item);
      continue;
    }
    const path = item.file.slice(0, end + 1);
    const entries = folders.get(path) ?? [];
    entries.push(item);
    folders.set(path, entries);
  }
  return (
    <>
      {[...folders].map(([path, children]) => (
        <details className="folder" key={path} open={selected?.file.startsWith(path)}>
          <summary title={path}>
            <Icon name="folder" /> {path.slice(prefix.length, -1)}
          </summary>
          <FileTree items={children} selected={selected} choose={choose} flat={false} prefix={path} />
        </details>
      ))}
      {leaves.map((i) => (
        <button
          type="button"
          className={'nav ' + (selected?.file === i.file ? 'active' : '')}
          key={i.file}
          onClick={() => choose(i)}
          title={i.file}
        >
          <Icon name="code" />
          <span>{i.file.slice(prefix.length)}</span>
          {!!i.line && <small>L{i.line}</small>}
        </button>
      ))}
    </>
  );
}

export function Files({
  tools,
  index,
  attach,
}: {
  tools: Tools;
  index: number;
  attach: (ref: Anchor) => void;
}) {
  const { request, error, lang: en } = tools;
  const [query, setQuery] = useState(''),
    [submitted, commit] = useState(''),
    [offset, move] = useState(0);
  const [list, setList] = useState<{ items: Item[]; next: number | null }>(),
    [file, open] = useState<Item>(),
    [source, show] = useState<Source>(),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!index) return;
    let active = true;
    setList(undefined);
    const load = async () => {
      const result = submitted
        ? await request<{ matches: Item[]; next: number | null }>({
            action: 'search',
            index,
            query: submitted,
            after: offset,
          }).then(({ matches, next }) => ({ items: matches, next }))
        : await request<Page<Item>>({ action: 'files', index, after: offset });
      if (active) setList(result);
    };
    void load().catch(error);
    return () => {
      active = false;
    };
  }, [request, index, offset, submitted, error]);
  useEffect(() => {
    show(undefined);
    if (!file) return;
    let active = true;
    const after = Math.floor(Math.max(0, (file.line ?? 1) - 1) / 200) * 200;
    void request<Source>({ action: 'source', file: file.file, digest: file.digest, index, after })
      .then((x) => {
        if (active) show({ ...x, start: after });
      })
      .catch(error);
    return () => {
      active = false;
    };
  }, [index, file, request, error]);
  useEffect(() => {
    if (source && file?.line)
      document.getElementById('line-' + file.line)?.scrollIntoView({ block: 'center' });
  }, [source, file]);
  return (
    <section className={'files ' + (file ? 'reading' : '')}>
      <aside>
        <header>
          <h2>{en ? 'Source' : '项目源码'}</h2>
          <button
            type="button"
            disabled={!tools.allow('chat') || busy}
            onClick={() => {
              setBusy(true);
              void request({ action: 'scan', key: key() })
                .then(tools.refresh)
                .catch(error)
                .finally(() => setBusy(false));
            }}
          >
            <Icon name="refresh" />
            {index ? (en ? 'Rescan' : '重新扫描') : en ? 'Scan' : '扫描'}
          </button>
        </header>
        <form
          className="search"
          onSubmit={(e) => {
            e.preventDefault();
            commit(query.trim());
            move(0);
          }}
        >
          <Icon name="search" />
          <input
            value={query}
            maxLength={128}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search"
            placeholder={en ? 'Search files or text' : '搜索文件或内容'}
          />
          <button type="submit">↵</button>
        </form>
        {!index ? (
          <Empty icon="folder">
            {en ? 'Scan the authorized workspace first.' : '先扫描已获准的项目，建立本地索引。'}
          </Empty>
        ) : (
          list && (
            <>
              <p className="muted">
                {en ? 'Index' : '索引'} v{index} · {submitted || (en ? 'Files' : '文件')}
              </p>
              {(offset > 0 || list.next !== null) && (
                <small>
                  {en ? 'Partial index · starts at ' : '仅显示当前页 · 起始位置 '}
                  {offset + 1}
                </small>
              )}
              <FileTree items={list.items} selected={file} choose={open} flat={!!submitted} />
              {!list.items.length && (
                <Empty icon="search">{en ? 'No matches in this page' : '本页未匹配'}</Empty>
              )}
              <footer>
                {offset > 0 && (
                  <button type="button" onClick={() => move(0)}>
                    {en ? 'First' : '首页'}
                  </button>
                )}
                {list.next !== null && (
                  <button type="button" onClick={() => move(list.next ?? 0)}>
                    {en ? 'Next' : '下一页'} →
                  </button>
                )}
              </footer>
            </>
          )
        )}
      </aside>
      <article>
        {!file ? (
          <Empty icon="code">
            {en
              ? 'Select a file to inspect its symbols and lines.'
              : '选择文件查看符号和行号，可按行添加到对话。'}
          </Empty>
        ) : (
          <>
            <header>
              <button type="button" onClick={() => open(undefined)}>
                ←
              </button>
              <b className="break">{file.file}</b>
              <span className="spacer" />
              <small>{short(file.digest)}</small>
            </header>
            {source && (
              <>
                <div className="toolbar">
                  <select
                    aria-label="Symbols"
                    value=""
                    onChange={(e) => open({ ...file, line: Number(e.target.value) })}
                  >
                    <option value="">
                      {en ? 'Local symbol hints' : '本地语法提示'}
                      {source.truncated ? ' · 128+' : ''}
                    </option>
                    {source.symbols.map((s) => (
                      <option key={s.line} value={s.line}>
                        {s.name} · L{s.line}
                      </option>
                    ))}
                  </select>
                  <span className="spacer" />
                  <small>{en ? 'Select a line to quote it' : '选择行号即可引用该行'}</small>
                </div>
                <div className="code">
                  {source.items.map((s, i) => {
                    const line = source.start + i + 1;
                    return (
                      <div id={'line-' + line} key={line} className={file.line === line ? 'highlight' : ''}>
                        <button
                          type="button"
                          aria-label={'L' + line}
                          onClick={() =>
                            attach({ index, file: file.file, digest: file.digest, line, end: line })
                          }
                        >
                          {line}
                        </button>
                        <code>{s}</code>
                      </div>
                    );
                  })}
                </div>
                <footer>
                  <button
                    type="button"
                    disabled={!source.start}
                    onClick={() => open({ ...file, line: source.start - 199 })}
                  >
                    ←
                  </button>{' '}
                  L{source.start + 1}–{source.start + source.items.length} / {source.total}
                  <button
                    type="button"
                    disabled={source.next === null}
                    onClick={() => open({ ...file, line: (source.next ?? 0) + 1 })}
                  >
                    →
                  </button>
                </footer>
              </>
            )}
          </>
        )}
      </article>
    </section>
  );
}

type Approval = {
  id: string;
  digest: string;
  revision: number;
  expires: number;
  action: string;
  prompt: string;
  model: string;
  provider: string;
  scope: unknown;
};
export function Inbox({ tools, epoch }: { tools: Tools; epoch: number }) {
  const { request, error, lang: en, refresh } = tools;
  const [page, update] = useState<Page<Approval>>(),
    [pos, set] = useState({ after: 0, watermark: 0 });
  useEffect(() => {
    if (!epoch) return;
    let alive = true;
    void request<Page<Approval>>({ action: 'inbox', ...pos })
      .then((x) => {
        if (alive) update(x);
      })
      .catch((e) => {
        if (pos.after) set({ after: 0, watermark: 0 });
        else error(e);
      });
    return () => {
      alive = false;
    };
  }, [pos, epoch, request, error]);
  const a = page?.items[0];
  if (!a || !page)
    return <Empty icon="shield">{en ? 'No requests awaiting approval' : '暂无待审批操作'}</Empty>;
  return (
    <section className="contents">
      <div className="bar">
        <h2>
          {a.action === 'execute'
            ? en
              ? 'Isolated execution'
              : '隔离执行申请'
            : en
              ? 'Model disclosure'
              : '模型外发申请'}
        </h2>
        <span className="spacer" />
        <button
          type="button"
          disabled={!pos.after}
          onClick={() => set({ after: pos.after - 1, watermark: page.cursor })}
        >
          ←
        </button>
        {pos.after + 1} / {page.total}
        <button
          type="button"
          disabled={page.next === null}
          onClick={() => set({ after: page.next ?? 0, watermark: page.cursor })}
        >
          →
        </button>
      </div>
      <p className="warning">
        {a.provider} · {a.model} · {en ? 'Expires' : '到期'} {when(a.expires)}
      </p>
      <pre>{a.prompt}</pre>
      {a.scope !== null && <Detail data={a.scope} />}
      <p className="mono">{a.digest}</p>
      <footer>
        {(['reject', 'approve'] as const).map((decision) => (
          <Confirm
            key={decision + a.id}
            title={en ? 'Confirm this decision' : '确认本次决定'}
            primary={decision === 'approve'}
            label={decision === 'approve' ? (en ? 'Approve once' : '仅批准本次') : en ? 'Reject' : '拒绝'}
            disabled={!tools.allow('approval') || a.expires <= Date.now()}
            run={async () => {
              try {
                await request({
                  action: 'decide',
                  decision,
                  approval: a.id,
                  revision: a.revision,
                  digest: a.digest,
                  key: key(),
                });
                set({ after: 0, watermark: 0 });
                refresh();
              } catch (e) {
                error(e);
              }
            }}
          >
            <p>
              {a.provider} · {a.model} · {short(a.id)}
            </p>
            <p>
              {en
                ? 'This decision does not write to your project. Review the candidate separately.'
                : '本次只决定所示请求。候选写回需要单独确认。'}
            </p>
          </Confirm>
        ))}
      </footer>
    </section>
  );
}
export function Organization({
  tools,
  epoch,
  compact = false,
  choose,
}: {
  tools: Tools;
  epoch: number;
  compact?: boolean;
  choose: (id: string) => void;
}) {
  type Task = {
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
  type View = Page<Task> & {
    workers: { id: string; state: string; generation: number; taskId: string; attempt: number }[];
    cases: unknown;
  };
  const [filter, search] = useState('');
  const [offset, move] = useState(0),
    [v, set] = useState<View>();
  const { request, error, lang: en } = tools;
  useEffect(() => {
    if (!epoch) return;
    let ok = true;
    const load = () =>
      request<View>({ action: 'organization', after: offset })
        .then((x) => {
          if (ok) set(x);
        })
        .catch(error);
    void load();
    return () => {
      ok = false;
    };
  }, [request, offset, epoch, error]);
  return (
    <section className="contents">
      <div className="bar">
        <h2>{compact ? (en ? 'Tasks' : '项目任务') : en ? 'Orchestration' : 'OWA 执行视图'}</h2>
        <span className="spacer" />
        <small>
          {v?.total ?? '—'} {en ? 'tasks' : '项任务'}
        </small>
      </div>
      {!v?.items.length && (
        <Empty icon="graph">
          {en
            ? 'No reported tasks yet. Guest progress appears on sync.'
            : '暂无已回传的工程任务，隔离环境进度以同步结果为准。'}
        </Empty>
      )}
      {!!v?.items.length && (
        <input
          className="filter"
          type="search"
          aria-label="Filter tasks"
          placeholder={en ? 'Find a task, role or state on this page' : '本页筛选任务、角色或状态'}
          value={filter}
          onChange={(e) => search(e.target.value)}
        />
      )}
      {v?.items
        .filter((t) =>
          [t.profile, t.run, t.goalId, t.id, t.state].some((s) =>
            s.toLowerCase().includes(filter.toLowerCase()),
          ),
        )
        .map((t) => (
          <article className="record" key={t.id}>
            <small>
              Goal · {short(t.goalId)} / Run · {short(t.run)}
            </small>
            <div className="bar">
              <Icon name="graph" />
              <strong>{t.profile}</strong>
              <span className="spacer" />
              <Status state={t.state} en={en} />
            </div>
            <code>
              {short(t.id)} · G{t.generation} · r{t.revision}
            </code>
            {t.session && (
              <button
                type="button"
                onClick={() => {
                  if (t.session) choose(t.session);
                }}
              >
                {en ? 'Source conversation' : '来源会话'} ↗
              </button>
            )}
            {t.dependencies ? (
              <div className="lineage">
                <small>
                  {t.dependencies.workstream} · {en ? 'Goal' : '目标'} r{t.dependencies.goalRevision} ·{' '}
                  {en ? 'Plan' : '计划'} {short(t.dependencies.planId)}
                </small>
                <div className="chain">
                  {t.dependencies.requires.map((id) => (
                    <button key={id} type="button" title={id} onClick={() => search(id)}>
                      {short(id)} ↦
                    </button>
                  ))}
                  {!t.dependencies.requires.length && (
                    <small>{en ? 'No prerequisites' : '无前置依赖'} ↦</small>
                  )}
                  <b>{t.profile}</b>
                </div>
              </div>
            ) : (
              <p className="muted">
                {en ? 'Dependencies unavailable in this record' : '历史记录未包含依赖视图'}
              </p>
            )}
            {v.workers
              .filter((w) => w.taskId === t.id)
              .map((w) => (
                <div className="node" key={w.id}>
                  Worker {short(w.id)} · G{w.generation} · #{w.attempt} <Status state={w.state} en={en} />
                </div>
              ))}
          </article>
        ))}
      {v && (
        <>
          <footer>
            {offset > 0 && (
              <button type="button" onClick={() => move(0)}>
                ←
              </button>
            )}
            {v.next !== null && (
              <button type="button" onClick={() => move(v.next ?? 0)}>
                →
              </button>
            )}
          </footer>
          <details>
            <summary>{en ? 'Interventions and handoff evidence' : '介入、交接与验收事实'}</summary>
            <Detail data={v.cases} />
          </details>
        </>
      )}
    </section>
  );
}
type Ticket = {
  id: string;
  kind: 'apply' | 'undo' | 'commit';
  state: string;
  expires: number;
  digest: string;
  run: string;
  branch: string | null;
  parent: string | null;
  commit?: string;
  files: string[];
  candidate: string;
};
type Review = {
  decision: { base: string; candidate: string; evidence: string[] };
  proof: null | { job: string; state: string; digest: string | null };
  eligible: boolean;
  tests: unknown;
  changes: { file: string; patch: string; from: string; to: string }[];
  tickets: Ticket[];
};
function TicketView({ tools, ticket: t }: { tools: Tools; ticket: Ticket }) {
  const { request, error, refresh, lang: en } = tools;
  const [record, show] = useState<unknown>();
  const label = {
    apply: en ? 'Apply' : '写回',
    undo: en ? 'Undo' : '撤销',
    commit: en ? 'Local commit' : '本地提交',
  }[t.kind];
  return (
    <article className="record">
      <div className="bar">
        <b>{label}</b>
        <code>{short(t.id)}</code>
        <span className="spacer" />
        <Status en={en} state={t.state} />
      </div>
      <p className="muted break">
        {t.files.join(' · ')} · {t.branch ?? '—'} / {short(t.commit ?? t.parent)}
      </p>
      {t.state === 'pending' && (
        <>
          <small>
            {en ? 'Expires' : '有效至'} {when(t.expires)}
          </small>
          <footer>
            {(['reject', 'approve'] as const).map((decision) => (
              <Confirm
                key={decision}
                label={decision === 'approve' ? (en ? 'Confirm ' : '确认') + label : en ? 'Reject' : '拒绝'}
                title={label}
                primary={decision === 'approve'}
                disabled={!tools.allow(t.kind === 'commit' ? 'git' : 'delivery') || t.expires <= Date.now()}
                run={async () => {
                  try {
                    await request({
                      action: 'confirm',
                      decision,
                      ticket: t.id,
                      digest: t.digest,
                      key: key(),
                    });
                    refresh();
                  } catch (e) {
                    error(e);
                  }
                }}
              >
                <Detail data={t} />
              </Confirm>
            ))}
          </footer>
        </>
      )}
      <button
        type="button"
        onClick={() => void request({ action: 'ticket', ticket: t.id }).then(show).catch(error)}
      >
        {en ? 'Inspect receipt' : '按原单据核查'}
      </button>
      {!!record && <Detail data={record} />}
    </article>
  );
}
function DiffLines({
  change,
  review,
  run,
  attach,
  en,
}: {
  change: Review['changes'][number];
  review: Review;
  run: string;
  attach?: ((anchor: ChangeAnchor) => void) | undefined;
  en: boolean;
}) {
  const { file, from, to, patch } = change;
  const lines = patch.split('\n');
  const header = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(lines[0] ?? '');
  if (!header) return <pre className="patch">{patch}</pre>;
  let old = Number(header[1]),
    next = Number(header[3]);
  const { base, candidate } = review.decision;
  return (
    <pre className="patch">
      {lines.map((text) => {
        const added = text.startsWith('+');
        if (!added && !text.startsWith('-'))
          return text ? <span key={text + ':' + old + ':' + next}>{text}</span> : null;
        const side = added ? 'candidate' : 'base',
          line = added ? next++ : old++;
        const label =
          (en ? 'Quote ' : '引用') +
          (added ? (en ? 'candidate' : '候选') : en ? 'base' : '基准') +
          ' L' +
          line;
        const anchor: ChangeAnchor = {
          run,
          file,
          base,
          candidate,
          side,
          digest: added ? to : from,
          line,
          end: line,
        };
        return (
          <span key={side + line} className={added ? 'plus' : 'minus'}>
            {attach ? (
              <button type="button" title={label} aria-label={label} onClick={() => attach(anchor)}>
                {line}
              </button>
            ) : (
              <small>{line}</small>
            )}
            {text}
          </span>
        );
      })}
    </pre>
  );
}

export function ReviewPane({
  tools,
  run,
  epoch,
  attach,
  evidence = false,
}: {
  tools: Tools;
  run: string;
  epoch: number;
  attach: (anchor: ChangeAnchor) => void;
  evidence?: boolean;
}) {
  const { request, error, refresh, lang: en } = tools;
  const [v, set] = useState<Review>();
  useEffect(() => {
    if (!epoch) return;
    if (!run) return;
    let ok = true;
    void request<Review>({ action: 'review', run })
      .then((x) => {
        if (ok) set(x);
      })
      .catch((e) => {
        if (ok) {
          set(undefined);
          error(e);
        }
      });
    return () => {
      ok = false;
    };
  }, [request, error, run, epoch]);
  if (!run || !v)
    return (
      <Empty icon={evidence ? 'shield' : 'diff'}>
        {en ? 'Select a verified candidate from the conversation.' : '在对话中选择已验证的候选版本。'}
      </Empty>
    );
  const { proof, decision, changes } = v;
  const candidate = decision.candidate;
  return (
    <section className="contents">
      <div className="bar">
        <b>
          {en ? 'Candidate' : '候选版本'} · {short(candidate)}
        </b>
        <span className="spacer" />
        <small>
          {changes.length} {en ? 'files' : '个文件'}
        </small>
      </div>
      <p className="muted">
        {en ? 'Base' : '基准'} {short(decision.base)} → {short(candidate)}
      </p>
      {evidence ? (
        <>
          <Detail data={decision} />
          <Detail data={v.tests} />
          {proof && <Detail data={proof} />}
        </>
      ) : (
        changes.map((change) => (
          <details key={change.file} open>
            <summary>{change.file}</summary>
            <DiffLines
              change={change}
              review={v}
              run={run}
              en={en}
              attach={tools.allow('chat') ? attach : undefined}
            />
          </details>
        ))
      )}
      {proof && (
        <p className="bar">
          {en ? 'Recheck' : '同候选复验'} <Status state={proof.state} en={en} />{' '}
          <code>{short(proof.job)}</code>
        </p>
      )}
      {v.eligible && changes.length > 0 ? (
        <>
          <footer>
            <Confirm
              label={en ? 'Verify again' : '复验原候选'}
              title={en ? 'Run the pinned suite' : '使用原验证套件'}
              disabled={
                !tools.allow('approval') ||
                !!(proof && !['passed', 'failed', 'cancelled'].includes(proof.state))
              }
              run={async () => {
                try {
                  await request({ action: 'verify', run, key: key(), candidate });
                  refresh();
                } catch (e) {
                  error(e);
                }
              }}
            >
              <p className="mono">{candidate}</p>
              <p>
                {en
                  ? 'Only the original test suite will run. Approve it in the inbox.'
                  : '提交后请在审批中心核准固定测试。不会重新生成候选。'}
              </p>
            </Confirm>
          </footer>
          {proof?.state === 'passed' && proof.digest && (
            <footer>
              {(['apply', 'undo', 'commit'] as const).map((kind) => (
                <button
                  type="button"
                  className="outline"
                  key={kind}
                  disabled={!tools.allow(kind === 'commit' ? 'git' : 'delivery')}
                  onClick={() =>
                    void request({
                      action: 'prepare',
                      kind,
                      key: key(),
                      candidate,
                      run,
                      proof: proof.digest ?? '',
                    })
                      .then(refresh)
                      .catch(error)
                  }
                >
                  {
                    {
                      apply: en ? 'Prepare write' : '准备写回',
                      undo: en ? 'Prepare undo' : '准备撤销',
                      commit: en ? 'Prepare commit' : '准备提交',
                    }[kind]
                  }
                </button>
              ))}
            </footer>
          )}
        </>
      ) : (
        <p>{en ? 'Read only' : '只读记录'}</p>
      )}
      {v.tickets.toReversed().map((t) => (
        <TicketView key={t.id} tools={tools} ticket={t} />
      ))}
    </section>
  );
}
export function Recovery({ tools, epoch }: { tools: Tools; epoch: number }) {
  const [data, set] = useState<{
    diagnostics: unknown;
    tickets: Ticket[];
    items: { key: string; action: string; state: string; at: number; reference?: string }[];
  }>();
  const [detail, show] = useState<unknown>();
  const { request, error, lang: en } = tools;
  useEffect(() => {
    if (!epoch) return;
    let live = true;
    void Promise.all([
      request({ action: 'diagnostics' }),
      request<NonNullable<typeof data>>({ action: 'recent', after: 0 }),
    ])
      .then(([diagnostics, v]) => {
        if (live) set({ ...v, diagnostics });
      })
      .catch(error);
    return () => {
      live = false;
    };
  }, [epoch, request, error]);
  return (
    <section className="contents">
      <h2>{en ? 'Verification & recovery' : '核查与恢复'}</h2>
      <p>
        {en
          ? 'Check the original receipt after a disconnect. Resolve uncertain results locally.'
          : '断线后按原单据核查。未知效果请在本机核销，避免重复操作。'}
      </p>
      <details open>
        <summary>{en ? 'Environment and checkpoint' : '环境与检查点'}</summary>
        <Detail data={data?.diagnostics} />
      </details>
      {data?.tickets.map((t) => (
        <TicketView tools={tools} key={t.id} ticket={t} />
      ))}
      <h3>{en ? 'Recent intents' : '近期操作'}</h3>
      {data?.items.map((i) => (
        <button
          type="button"
          className="nav"
          key={i.key}
          onClick={() => void request({ action: 'lookup', intent: i.key }).then(show).catch(error)}
        >
          <code>{short(i.key)}</code>
          {i.action}
          <span className="spacer" />
          <Status state={i.state} en={en} />
        </button>
      ))}
      {!!detail && <Detail data={detail} />}
    </section>
  );
}
