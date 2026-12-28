import { useHost } from './host.js';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type Feedback, Hunk, type Link, type Patch } from './change-code.js';
import { useChangeFeedback } from './change-feedback.js';
import { type Change, parseChange, visible } from './change-lines.js';
import { ChangeMenu, ToolButton } from './change-menu.js';
import { Counts, FileIcon, FileTree } from './change-tree.js';
import type { Tools } from './channel.js';
import type { DeliveryHint, Ticket } from './intent.js';
import { Icon } from './ui.js';
import type { ReviewPoint } from './channel.js';

export type Review = {
  create?: string;
  decision: { id: string; base: string; candidate: string; evidence: string[] };
  proof: null | {
    job: string;
    state: string;
    candidate: string;
    digest: string | null;
    test?: { status: string; exit: number | null };
  };
  eligible: boolean;
  delivery?: DeliveryHint;
  tests: unknown;
  changes: Change[];
  tickets: Ticket[];
};
function summarize(changes: Change[]) {
  let added = 0,
    removed = 0,
    complete = true;
  const files = changes.map(({ file, patch }) => {
    const hunk = parseChange(patch);
    if (!hunk) complete = false;
    else {
      added += hunk.counts.added;
      removed += hunk.counts.removed;
    }
    return {
      path: visible(file, false),
      counts: hunk && { added: hunk.counts.added, removed: hunk.counts.removed },
    };
  });
  return { files, total: complete ? { added, removed } : undefined };
}

// Only the latest visible candidate is read. Keep counts here, never the
// patch, delivery state or authority to act on the review.
export function ChangeSummary({
  tools: { request, lang: en },
  run,
  inspect,
  saved = false,
}: {
  tools: Tools;
  run: string;
  inspect: (id: string) => void;
  saved?: boolean;
}) {
  const [summary, set] = useState<ReturnType<typeof summarize>>();
  const [all, expand] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    let attempt = 0;
    let timer: number | undefined;
    const read = () => {
      void request<Review>({ action: 'review', run })
        .then(({ decision, changes }) => {
          if (!active) return;
          if (decision.id === run && decision.candidate && changes.length) {
            set(summarize(changes));
            setLoading(false);
            return;
          }
          // A completed delivery can be projected a few milliseconds before
          // its immutable review row becomes visible. Keep the card in place
          // and retry the read instead of falling back to a lone link.
          if (attempt++ < 3) timer = window.setTimeout(read, 160 * 2 ** attempt);
          else setLoading(false);
        })
        .catch(() => {
          if (!active) return;
          if (attempt++ < 3) timer = window.setTimeout(read, 160 * 2 ** attempt);
          else setLoading(false);
        });
    };
    read();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [request, run]);
  const label = saved ? (en ? 'View changes' : '查看变更') : en ? 'Inspect changes' : '审查差异与证据';
  const files = summary?.files ?? [];
  const more = files.length - 3;
  const heading = saved ? (en ? 'Edited' : '已编辑') : en ? 'Candidate changes' : '候选变更';
  return (
    <div className="change-summary" data-loading={loading && !summary ? 'true' : undefined}>
      <header>
        <span className="change-icon">
          <Icon name="diff" size={18} />
        </span>
        <div>
          <b>
            {summary
              ? `${heading} · ${files.length} ${en ? (files.length === 1 ? 'file' : 'files') : '个文件'}`
              : en
                ? 'Change summary'
                : '变更摘要'}
          </b>
          {summary?.total ? (
            <Counts {...summary.total} />
          ) : (
            <small className="change-summary-state">
              {loading
                ? en
                  ? 'Loading changed files…'
                  : '正在读取变更文件…'
                : en
                  ? 'Open to inspect'
                  : '可打开查看详情'}
            </small>
          )}
        </div>
        <span className="spacer" />
        <button
          type="button"
          className="outline"
          aria-label={label}
          title={label}
          onClick={() => inspect(run)}
        >
          {summary ? (en ? 'Review' : '查看变更') : label}
        </button>
      </header>
      {summary && (
        <>
          <ul>
            {(all ? files : files.slice(0, 3)).map(({ path, counts }) => (
              <li key={path}>
                <bdi dir="ltr" title={path}>
                  <span>{path.slice(0, path.lastIndexOf('/') + 1)}</span>
                  {path.slice(path.lastIndexOf('/') + 1)}
                </bdi>
                {counts && <Counts {...counts} />}
              </li>
            ))}
          </ul>
          {more > 0 && (
            <button type="button" aria-expanded={all} onClick={() => expand(!all)}>
              {all
                ? en
                  ? 'Show less'
                  : '收起'
                : en
                  ? 'Show ' + more + ' more'
                  : '再显示 ' + more + ' 个文件'}
              <Icon name={all ? 'up' : 'down'} size={14} />
            </button>
          )}
        </>
      )}
    </div>
  );
}

const filesPerPage = 48;
const scopes = ['all', 'pending', 'done'] as const;
type Scope = (typeof scopes)[number];
type Mode = 'auto' | 'split' | 'unified';

function withValue<T>(values: Set<T>, item: T, enabled: boolean) {
  const next = new Set(values);
  if (enabled) next.add(item);
  else next.delete(item);
  return next;
}

function FileChange({
  reading,
  change,
  link,
  attach,
  split,
  spaces,
  wrap,
  en,
  created,
  open,
  toggle,
  active,
  reviewed,
  check,
  focusOnly,
}: {
  reading: ReviewPoint | undefined;
  change: Patch;
  link: Link;
  attach: Feedback;
  split: boolean;
  spaces: boolean;
  wrap: boolean;
  en: boolean;
  created: boolean;
  open: boolean;
  toggle: () => void;
  active: boolean;
  reviewed: boolean;
  check: () => void;
  focusOnly: () => void;
}) {
  const { writeText } = useHost();
  const { file, hunk } = change;
  const path = visible(file, false),
    cut = path.lastIndexOf('/') + 1;
  const review = en ? 'Mark as reviewed' : '标记为已审查';
  const feedback = en ? 'Quote a changed line' : '引用改动行';
  const [copy, setCopy] = useState<'ok' | 'failed'>();
  async function copyText(text: string) {
    try {
      await writeText(text);
      setCopy('ok');
    } catch {
      setCopy('failed');
    }
  }
  useEffect(() => {
    if (!copy) return;
    const timer = setTimeout(() => setCopy(undefined), 2000);
    return () => clearTimeout(timer);
  }, [copy]);
  const first = hunk?.rows.find((row) => !row.common);
  const line = first?.right ?? first?.left;
  return (
    <section className={'diff-file' + (reviewed ? ' reviewed' : '')} data-active={active}>
      <div className="diff-file-bar">
        <button
          type="button"
          className="file-toggle"
          title={path}
          aria-label={path}
          aria-expanded={open}
          onClick={toggle}
        >
          <Icon name={open ? 'down' : 'arrow'} size={13} />
          <FileIcon file={file} />
          <bdi dir="ltr">
            <span>{path.slice(0, cut)}</span>
            <b className={created ? 'created' : undefined}>{path.slice(cut)}</b>
          </bdi>
        </button>
        {copy ? (
          <small role="status">
            {copy === 'ok' ? (en ? 'Copied' : '已复制') : en ? 'Copy failed' : '复制失败'}
          </small>
        ) : (
          hunk && <Counts {...hunk.counts} />
        )}
        <button
          type="button"
          className="review-check"
          aria-pressed={reviewed}
          title={review}
          aria-label={review + ' · ' + path}
          onClick={check}
        >
          <span>{reviewed && <Icon name="tick" size={12} />}</span>
        </button>
        {attach && line && (
          <button
            className="quote-change"
            type="button"
            title={feedback + ' L' + line.line}
            aria-label={feedback + ' · ' + path}
            onClick={() =>
              attach({
                ...link,
                file,
                side: line.side,
                line: line.line,
                end: line.line,
                digest: line.side === 'candidate' ? change.to : change.from,
              })
            }
          >
            <Icon name="chat" size={15} />
          </button>
        )}
        <ChangeMenu
          label={(en ? 'File actions' : '文件操作') + ' · ' + path}
          trigger={<Icon name="more" size={16} />}
        >
          <button type="button" onClick={focusOnly}>
            {en ? 'Expand only this file' : '仅展开此文件'}
          </button>
          <button type="button" onClick={() => void copyText(file)}>
            {en ? 'Copy path' : '复制相对路径'}
          </button>
          <button type="button" onClick={() => void copyText(change.patch)}>
            {en ? 'Copy patch' : '复制补丁'}
          </button>
        </ChangeMenu>
      </div>
      {open && (
        <Hunk
          key={String(split)}
          reading={reading}
          change={change}
          link={link}
          attach={attach}
          split={split}
          spaces={spaces}
          wrap={wrap}
          en={en}
        />
      )}
    </section>
  );
}
export type ReviewNavigation = {
  history?: ReactNode;
  actions?: ReactNode;
  historical?: boolean;
  delivery?: { open: boolean; set: (value: boolean) => void };
};
export function Changes({
  tools,
  session,
  review,
  link,
  attach,
  en,
  refresh,
  stale,
  attention,
  navigation,
  children,
}: {
  tools: Tools;
  session: string;
  review: Review;
  link: Link;
  attach: Feedback;
  en: boolean;
  refresh: () => void;
  stale: boolean;
  attention: boolean;
  navigation?: ReviewNavigation | undefined;
  children: ReactNode;
}) {
  const { changes, create } = review;
  const files = useMemo(
    () => changes.map((change) => ({ ...change, hunk: parseChange(change.patch) })),
    [changes],
  );
  const feedback = useChangeFeedback(tools, session, link, files, attach);
  const root = useRef<HTMLFieldSetElement>(null),
    list = useRef<HTMLDivElement>(null);
  const [width, measure] = useState(0);
  const [folder, setFolder] = useState<boolean>();
  const [mode, layout] = useState<Mode>('auto');
  const [spaces, setSpaces] = useState(false),
    [wrap, setWrap] = useState(true);
  const [query, setQuery] = useState(''),
    [scope, filter] = useState<Scope>('all');
  const [reviewed, mark] = useState(new Set<string>());
  const [reading] = useState(() => {
    const p = tools.reviewReading?.point;
    return p?.run === link.run && p.candidate === link.candidate && changes[p.index] ? p : undefined;
  });
  const initialFile = reading && changes[reading.index]?.file;
  const [selection, select] = useState(initialFile ?? changes[0]?.file),
    [jump, locate] = useState<string>();
  const [open, expand] = useState(() => {
    const opened = new Set((changes.length <= 4 ? changes : changes.slice(0, 1)).map((x) => x.file));
    if (initialFile) opened.add(initialFile);
    return opened;
  });
  const [page, move] = useState(Math.floor((reading?.index ?? 0) / filesPerPage));
  const [localDelivery, setLocalDelivery] = useState(false);
  const showDelivery = navigation?.delivery?.open ?? localDelivery;
  const details = navigation?.delivery?.set ?? setLocalDelivery;
  const deliveryButton = useRef<HTMLButtonElement>(null);
  const floating = width < 690,
    tree = folder ?? (!floating && files.length > 1);
  const split =
    mode === 'auto' ? width - (tree && !floating ? Math.min(256, width * 0.26) : 0) >= 680 : mode === 'split';
  const visibleFiles = useMemo(
    () =>
      files.filter(
        ({ file }) =>
          (scope === 'all' || reviewed.has(file) === (scope === 'done')) &&
          file.toLowerCase().includes(query.trim().toLowerCase()),
      ),
    [files, query, reviewed, scope],
  );
  const offset =
    Math.max(0, Math.min(page, Math.floor((visibleFiles.length - 1) / filesPerPage))) * filesPerPage;
  const group = visibleFiles.slice(offset, offset + filesPerPage);
  const allOpen = group.every(({ file }) => open.has(file));
  const current = group.some((x) => x.file === selection) ? selection : group[0]?.file;
  const totals = { added: 0, removed: 0 };
  const known = files.every(({ hunk }) => {
    if (!hunk) return false;
    totals.added += hunk.counts.added;
    totals.removed += hunk.counts.removed;
    return true;
  });
  const ticket = review.tickets.findLast((t) => t.branch);
  const title = navigation?.historical ? (en ? 'Earlier' : '历史') : en ? 'Turn' : '本轮';
  const restoring = useRef(!!reading);
  useLayoutEffect(() => {
    const view = list.current;
    if (!view?.clientHeight || !width || !reading || !restoring.current) return;
    const file = view.querySelectorAll<HTMLElement>('.diff-file')[reading.index % filesPerPage];
    if (!file) return;
    const row =
      reading.line &&
      file.querySelector<HTMLElement>('[data-side="' + reading.side + '"][data-line="' + reading.line + '"]');
    view.scrollTop +=
      (row || file).getBoundingClientRect().top - view.getBoundingClientRect().top - reading.top;
    restoring.current = false;
  }, [width, reading]);
  function rememberReview() {
    const view = list.current;
    const state = tools.reviewReading;
    if (!view?.clientHeight || !state || restoring.current) return;
    const top = view.getBoundingClientRect().top;
    const entries = Array.from(view.querySelectorAll<HTMLElement>('.diff-file'));
    const at = entries.findIndex((el) => el.getBoundingClientRect().bottom > top + 1);
    const file = entries[at];
    const item = group[at];
    if (!file || !item) return;
    const row = Array.from(file.querySelectorAll<HTMLElement>('[data-line]')).find(
      (el) => el.getBoundingClientRect().bottom > top + 38,
    );
    const side = row?.dataset['side'];
    const point: ReviewPoint = {
      run: link.run,
      candidate: link.candidate,
      index: files.indexOf(item),
      top: Math.round((row ?? file).getBoundingClientRect().top - top),
      expanded: !!file.querySelector('[data-expanded=true]'),
      ...(row && (side === 'base' || side === 'candidate') && { line: Number(row.dataset['line']), side }),
    };
    if (JSON.stringify(state.point) !== JSON.stringify(point)) state.save(point);
  }
  const scrollFile = () => {
    rememberReview();
    const view = list.current;
    if (!view || !tree || floating) return;
    const frame = view.getBoundingClientRect();
    const entries = view.querySelectorAll<HTMLElement>('.diff-file');
    const active = view.querySelector<HTMLElement>('.diff-file[data-active=true]')?.getBoundingClientRect();
    if (active && active.bottom > frame.top + 1 && active.top < frame.bottom - 1) return;
    const first = [...entries].findIndex((el) => el.getBoundingClientRect().bottom > frame.top + 1);
    if (first >= 0) select(group[first]?.file);
  };
  const options = {
    all: en ? 'All changes' : '全部变更',
    pending: en ? 'Unreviewed' : '未审查',
    done: en ? 'Reviewed' : '已审查',
  };
  const labels = {
    auto: en ? 'Automatic' : '自动',
    split: en ? 'Split' : '并排',
    unified: en ? 'Unified' : '统一',
  };
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measureWidth = () => measure(el.clientWidth);
    const observer = new ResizeObserver(measureWidth);
    measureWidth();
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!jump || !list.current) return;
    const pos = group.findIndex((x) => x.file === jump);
    const el = list.current.querySelectorAll<HTMLElement>('.diff-file')[pos];
    if (el) {
      list.current.scrollTop += el.getBoundingClientRect().top - list.current.getBoundingClientRect().top;
      el.querySelector<HTMLButtonElement>('.file-toggle')?.focus({ preventScroll: true });
    }
    locate(undefined);
  }, [jump, group]);
  function pick(file: string | undefined, only = false) {
    if (!file) return;
    const index = visibleFiles.findIndex((x) => x.file === file);
    if (index < 0) return;
    move(Math.floor(index / filesPerPage));
    expand(only ? new Set([file]) : withValue(open, file, true));
    select(file);
    locate(file);
    details(false);
    if (floating) setFolder(false);
  }
  function reset(next: string, kind: Scope) {
    setQuery(next);
    filter(kind);
    move(0);
    const first = files.find(
      ({ file }) =>
        (kind === 'all' || reviewed.has(file) === (kind === 'done')) &&
        file.toLowerCase().includes(next.trim().toLowerCase()),
    );
    select(first?.file);
    if (first) expand(new Set([first.file]));
    if (list.current) list.current.scrollTop = 0;
  }
  function toggleGroup() {
    const next = new Set(open);
    for (const { file } of group)
      if (allOpen) next.delete(file);
      else next.add(file);
    expand(next);
  }
  const foldTitle =
    visibleFiles.length > filesPerPage
      ? allOpen
        ? en
          ? 'Collapse page'
          : '折叠本页'
        : en
          ? 'Expand page'
          : '展开本页'
      : allOpen
        ? en
          ? 'Collapse all'
          : '全部折叠'
        : en
          ? 'Expand all'
          : '全部展开';
  const filterButton = (
    <ToolButton
      title={en ? 'Filter files' : '筛选变更文件'}
      icon="filter"
      pressed={!!query || scope !== 'all'}
      click={() => {
        setFolder(true);
        details(false);
        requestAnimationFrame(() =>
          root.current?.querySelector<HTMLInputElement>('.diff-tree input')?.focus(),
        );
      }}
    />
  );
  const refreshButton = (
    <ToolButton title={en ? 'Refresh tab' : '刷新标签页'} icon="refresh" click={refresh} />
  );
  const wrapButton = (
    <ToolButton
      title={en ? 'Wrap lines' : '自动换行'}
      icon="wrap"
      pressed={wrap}
      click={() => setWrap(!wrap)}
    />
  );
  const foldButton = <ToolButton title={foldTitle} icon={allOpen ? 'fold' : 'unfold'} click={toggleGroup} />;
  const modes = (['auto', 'unified', 'split'] as const).map((value) => (
    <button type="button" key={value} aria-pressed={mode === value} onClick={() => layout(value)}>
      {labels[value]}
      {value === mode && <Icon name="tick" size={14} />}
    </button>
  ));
  const spacesButton = (
    <button type="button" aria-pressed={spaces} onClick={() => setSpaces(!spaces)}>
      {en ? 'Whitespace' : '显示空白'}
      {spaces && <Icon name="tick" size={14} />}
    </button>
  );
  const filters = scopes.map((value) => (
    <button type="button" key={value} aria-pressed={scope === value} onClick={() => reset(query, value)}>
      {options[value]}
      {value === scope && <Icon name="tick" size={14} />}
    </button>
  ));
  const deliveryLabel = en ? 'Tests and delivery' : '测试与交付';
  const treeLabel = tree ? (en ? 'Hide files' : '隐藏文件') : en ? 'Show files' : '显示文件';

  return (
    <fieldset
      className="review-files"
      aria-label={en ? 'Changes' : '变更'}
      ref={root}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
        if (showDelivery) {
          e.preventDefault();
          details(false);
          deliveryButton.current?.focus();
        } else if (tree && floating) {
          e.preventDefault();
          setFolder(false);
        }
      }}
    >
      <div className="diff-tools">
        <div className="diff-scope">
          <ChangeMenu
            label={en ? 'Change scope' : '变更范围'}
            trigger={
              <>
                {title}
                <Icon name="down" size={13} />
                {known && <Counts {...totals} />}
              </>
            }
          >
            <small>
              {en ? files.length + ' files' : files.length + ' 个文件'} ·{' '}
              {en ? reviewed.size + ' reviewed' : '已审查 ' + reviewed.size}
            </small>
            {filters}
            {navigation?.history && (
              <>
                <hr />
                {navigation.history}
              </>
            )}
          </ChangeMenu>
        </div>
        {width >= 605 && (
          <div className="diff-base">
            <ChangeMenu
              label={en ? 'Compare versions' : '比较版本'}
              trigger={
                <>
                  {en ? 'Base' : '基准'}
                  <span>→</span>
                  {en ? 'Candidate' : '候选'}
                  <Icon name="down" size={13} />
                </>
              }
            >
              <small>{en ? 'Candidate patch' : '本次候选补丁'}</small>
              <p>
                {en ? 'Base' : '基准'} <code>{link.base.slice(0, 8)}</code>
              </p>
              <p>
                {en ? 'Candidate' : '候选'} <code>{link.candidate.slice(0, 8)}</code>
              </p>
              {ticket?.branch && (
                <p>
                  {en ? 'Receipt branch' : '单据分支'} <bdi>{visible(ticket.branch, false)}</bdi>
                </p>
              )}
              <hr />
              <button type="button" onClick={() => details(true)}>
                <Icon name="shield" size={15} />
                {deliveryLabel}
              </button>
            </ChangeMenu>
          </div>
        )}
        <span className="spacer" />
        {stale && (
          <small role="status" aria-label={en ? 'Checking for updates…' : '正在核对最新结果…'}>
            …
          </small>
        )}
        {feedback.button}
        <div className="diff-controls">
          <ChangeMenu label={en ? 'More options' : '更多选项'} trigger={<Icon name="more" size={17} />}>
            {width < 375 && (
              <>
                {modes}
                <hr />
              </>
            )}
            {spacesButton}
            {width < 505 && (
              <div className="diff-mini">
                {filterButton}
                {refreshButton}
                {wrapButton}
                {width < 375 && foldButton}
              </div>
            )}
            {navigation?.actions && (
              <>
                <hr />
                <div className="diff-mini">{navigation.actions}</div>
              </>
            )}
          </ChangeMenu>
          {width >= 505 && (
            <>
              {filterButton}
              {refreshButton}
              {wrapButton}
            </>
          )}
          {width >= 375 && (
            <>
              {foldButton}
              <ChangeMenu
                label={en ? 'Diff layout' : '差异布局'}
                trigger={
                  <>
                    <Icon name={split ? 'split' : 'unified'} size={16} />
                    <Icon name="down" size={12} />
                  </>
                }
              >
                {modes}
              </ChangeMenu>
            </>
          )}
        </div>
        <button
          type="button"
          className="delivery-toggle"
          aria-expanded={showDelivery}
          ref={deliveryButton}
          title={deliveryLabel}
          aria-label={deliveryLabel}
          onClick={() => {
            details(!showDelivery);
            if (floating) setFolder(false);
          }}
        >
          {attention && <span className="diff-attention" />}
          {ticket?.branch ? 'Git' : en ? 'Deliver' : '交付'}{' '}
          <Icon name={showDelivery ? 'up' : 'down'} size={13} />
        </button>
        <ToolButton
          title={treeLabel}
          icon="folder"
          pressed={tree}
          click={() => {
            setFolder(!tree);
            details(false);
          }}
        />
      </div>
      {(query || scope !== 'all') && (
        <div className="diff-filter-bar">
          <span>
            {options[scope]}
            {query && ' · ' + query}
          </span>
          <small>
            {visibleFiles.length}/{files.length}
          </small>
          <ToolButton title={en ? 'Clear filter' : '清除筛选'} icon="close" click={() => reset('', 'all')} />
        </div>
      )}
      {!showDelivery && feedback.panel}
      <div className="diff-body" inert={showDelivery}>
        <div
          className="diff-scroll"
          ref={list}
          onScroll={scrollFile}
          onClickCapture={(event) => {
            if ((event.target as Element).closest('.diff-position,.diff-gap'))
              requestAnimationFrame(rememberReview);
          }}
          inert={floating && tree}
        >
          {visibleFiles.length > filesPerPage && (
            <div className="diff-position">
              <button
                type="button"
                disabled={!offset}
                onClick={() => pick(visibleFiles[offset - filesPerPage]?.file)}
              >
                {en ? 'Previous files' : '上一组文件'}
              </button>
              <small>
                {offset + 1}–{offset + group.length} / {visibleFiles.length}
              </small>
              <button
                type="button"
                disabled={offset + group.length >= visibleFiles.length}
                onClick={() => pick(visibleFiles[offset + filesPerPage]?.file)}
              >
                {en ? 'Next files' : '下一组文件'}
              </button>
            </div>
          )}
          {!files.length ? (
            <p className="diff-empty">{en ? 'No changed files reported.' : '没有回传变更文件。'}</p>
          ) : !group.length ? (
            <p className="diff-empty">{en ? 'No matching files' : '没有匹配的文件'}</p>
          ) : null}
          {group.map((change) => (
            <FileChange
              key={change.file}
              reading={initialFile === change.file ? reading : undefined}
              change={change}
              link={link}
              attach={feedback.attach}
              split={split}
              spaces={spaces}
              wrap={wrap}
              en={en}
              created={create === change.file}
              active={current === change.file}
              reviewed={reviewed.has(change.file)}
              check={() => mark(withValue(reviewed, change.file, !reviewed.has(change.file)))}
              open={open.has(change.file)}
              toggle={() => {
                select(change.file);
                expand(withValue(open, change.file, !open.has(change.file)));
              }}
              focusOnly={() => pick(change.file, true)}
            />
          ))}
        </div>
        {tree && (
          <FileTree
            en={en}
            create={create}
            current={current}
            files={visibleFiles}
            pick={pick}
            reviewed={reviewed}
            query={query}
            search={(value) => reset(value, scope)}
          />
        )}
      </div>
      {showDelivery && (
        <div className="diff-delivery">
          <div>
            <b>{deliveryLabel}</b>
            <span className="spacer" />
            <button
              type="button"
              onClick={() => {
                details(false);
                deliveryButton.current?.focus();
              }}
            >
              <Icon name="code" size={15} />
              {en ? 'Back to code' : '返回代码'}
            </button>
          </div>
          {children}
        </div>
      )}
    </fieldset>
  );
}
