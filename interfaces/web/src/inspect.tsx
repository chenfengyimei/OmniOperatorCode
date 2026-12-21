import { engineeringMode } from './mode-info.ts';
import type { ModelScope } from '@omnioperator/wb-contracts';
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { label, title, type Board, type Link } from './board/data.js';
import { taskName } from './board/progress.js';
import { ApprovalScope, TestSummary, TicketSummary, WorkSummary } from './review-summary.js';
import { requestText } from './request-text.js';
import { InterruptedTurns } from './board/home.js';
import { Changes, type Review } from './changes.js';
import type { Anchor, ChangeAnchor, SourceItem as Item, Page, SourcePage, Tools } from './channel.js';
import { key, matchesSource, NotSent } from './channel.js';
import { type Approval, checkedScope } from './chat-approval.js';
import { useReceiptHeading } from './focus.js';
import { deliveryHint, type RecentPage, type Ticket, validRecent } from './intent.js';
import { BudgetView } from './privacy.js';
import { WorkingFolder } from './projects.js';
import type { useApprovalDecisions, useDelivery, useOperationReceipt } from './receipt.js';
import { RecentIntents } from './recent.js';
import { InspectTicket, unresolved, useDeadline } from './ticket.js';
import { type Task, Trace, type View } from './trace.js';
import { Confirm, Empty, Icon, Status, when } from './ui.js';
import { templateFile, templateStart, WebPreview, webDocument } from './web-preview.js';

export type { Item };

type Source = SourcePage & { symbols: { name: string; line: number }[]; truncated: boolean; start: number };
type OpenTab = (item: Item, preview: boolean) => void;

function FileTree({
  items,
  selected,
  choose,
  openTab,
  en,
  webOnly,
  prefix = '',
  flat,
}: {
  items: Item[];
  selected: Item | undefined;
  choose: (item: Item) => void;
  openTab: OpenTab | undefined;
  en: boolean;
  webOnly: boolean;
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
          <FileTree
            items={children}
            selected={selected}
            choose={choose}
            openTab={openTab}
            en={en}
            webOnly={webOnly}
            flat={false}
            prefix={path}
          />
        </details>
      ))}
      {leaves.map((i) => {
        const label = (en ? 'Open in new tab ' : '在新标签页打开 ') + i.file;
        const row = (
          <button
            type="button"
            className={'nav ' + (selected?.file === i.file ? 'active' : '')}
            aria-current={selected?.file === i.file ? 'true' : undefined}
            key={i.file}
            onClick={(event) => {
              if (openTab && (event.metaKey || event.ctrlKey)) openTab(i, webOnly);
              else choose({ ...i });
            }}
            title={i.file}
          >
            <Icon name={webOnly ? 'globe' : 'code'} />
            <span>{i.file.slice(prefix.length)}</span>
            {!!i.line && <small>L{i.line}</small>}
          </button>
        );
        return openTab ? (
          <div key={i.file} className="file-tab-row">
            {row}
            <button type="button" title={label} aria-label={label} onClick={() => openTab(i, webOnly)}>
              <Icon name="external" size={14} />
            </button>
          </div>
        ) : (
          row
        );
      })}
    </>
  );
}

function SourceLines({
  prefix,
  source,
  index,
  selected,
  attach,
  en,
}: {
  prefix: string;
  source: Source;
  index: number;
  selected: number | undefined;
  attach: (ref: Anchor) => void;
  en: boolean;
}) {
  const first = source.start + 1;
  const last = source.start + source.items.length;
  const [cursor, move] = useState(selected || first);
  return (
    <section className="code" aria-label={en ? 'Quote a source line' : '引用源码行'}>
      {source.items.map((text, i) => {
        const line = first + i;
        return (
          <div id={prefix + 'line-' + line} key={line} className={selected === line ? 'highlight' : ''}>
            <button
              type="button"
              aria-label={'L' + line}
              aria-describedby={prefix + 'source-text-' + line}
              tabIndex={cursor === line ? 0 : -1}
              onFocus={() => move(line)}
              onKeyDown={(event) => {
                if (
                  event.altKey ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.shiftKey ||
                  event.nativeEvent.isComposing
                )
                  return;
                let next: number;
                switch (event.key) {
                  case 'Home':
                    next = first;
                    break;
                  case 'End':
                    next = last;
                    break;
                  case 'ArrowUp':
                    next = Math.max(first, line - 1);
                    break;
                  case 'ArrowDown':
                    next = Math.min(last, line + 1);
                    break;
                  default:
                    return;
                }
                event.preventDefault();
                document
                  .getElementById(prefix + 'line-' + next)
                  ?.querySelector('button')
                  ?.focus();
              }}
              onClick={() => attach({ index, file: source.file, digest: source.digest, line, end: line })}
            >
              {line}
            </button>
            <code id={prefix + 'source-text-' + line}>{text}</code>
          </div>
        );
      })}
    </section>
  );
}

function QuoteRange({
  source,
  index,
  initial,
  open,
  attach,
  en,
}: {
  source: Source;
  index: number;
  initial: number;
  open: (item: Item) => void;
  attach: (a: Anchor) => void;
  en: boolean;
}) {
  const [start, setStart] = useState(String(initial)),
    [end, setEnd] = useState(String(initial));
  const first = Number(start),
    last = Number(end);
  const locatable = Number.isInteger(first) && first >= 1 && first <= source.total;
  const valid =
    locatable && Number.isInteger(last) && last >= first && last - first < 32 && last <= source.total;
  const { file, digest } = source;
  return (
    <form
      autoComplete="off"
      className="quote-range"
      onSubmit={(e) => {
        e.preventDefault();
        if (locatable) open({ file, digest, line: first });
      }}
    >
      <label>
        {en ? 'Line' : '起始行'}{' '}
        <input
          autoComplete="off"
          type="number"
          value={start}
          min={1}
          max={source.total}
          onChange={(e) => {
            setStart(e.target.value);
            setEnd(e.target.value);
          }}
        />
      </label>
      <button type="submit" disabled={!locatable}>
        {en ? 'Go' : '跳转'}
      </button>
      <label>
        {en ? 'Through' : '结束行'}{' '}
        <input
          autoComplete="off"
          type="number"
          value={end}
          min={first}
          max={Math.min(first + 31, source.total)}
          onChange={(e) => setEnd(e.target.value)}
        />
      </label>
      <button
        type="button"
        disabled={!valid}
        onClick={() => attach({ file, digest, index, line: first, end: last })}
      >
        {en ? 'Quote range' : '引用选段'}
      </button>
      <small role="status">
        {valid
          ? en
            ? 'Up to 32 lines'
            : '最多 32 行'
          : en
            ? 'Select 1–32 lines within this file.'
            : '请选择文件内连续 1–32 行。'}
      </small>
    </form>
  );
}

export function Files({
  actions,
  webOnly = false,
  openTab,
  prefix = '',
  refresh = 0,
  projects,
  scan,
  tools,
  index,
  attach,
  file,
  open,
  expired,
}: {
  tools: Tools;
  prefix?: string;
  refresh?: number;
  projects: () => void;
  scan: ReturnType<typeof useOperationReceipt>;
  actions?: ReactNode;
  webOnly?: boolean;
  openTab?: OpenTab;
  file: Item | undefined;
  open: (item?: Item) => void;
  expired: boolean;
  index: number;
  attach: (ref: Anchor) => void;
}) {
  const { request, error, lang: en } = tools;
  const [query, setQuery] = useState(''),
    [submitted, commit] = useState(''),
    [offset, move] = useState(0);
  const [listing, setList] = useState<{
      items: Item[];
      next: number | null;
      offset: number;
      query: string;
    }>(),
    [result, show] = useState<{ selection: Item; preview: Source }>(),
    [unreadable, reject] = useState(''),
    [notSent, failScan] = useState(''),
    [pages, track] = useState<number[]>([]);
  // A suspended tab retains its exact list and scroll position while revalidating.
  const list = listing?.offset === offset && listing.query === submitted ? listing : undefined;
  const [templates, setTemplates] = useState(false);
  const previewing = webOnly && !!file;
  const rows = !webOnly
    ? list?.items
    : templates
      ? list?.items.filter((item) => item.line && templateFile(item))
      : list?.items.filter(webDocument);
  function search(value: string, templates = false) {
    setTemplates(templates);
    commit(value);
    track([]);
    move(0);
  }
  const scanFailure = notSent || scan.reason;
  const tree = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const selectedFile = file?.file;
  const previousFile = useRef(selectedFile);
  const jumpTarget = useRef<{ item: Item; trigger: Element | null } | undefined>(undefined);
  function jump(item: Item) {
    jumpTarget.current = { item, trigger: document.activeElement };
    open(item);
  }
  useLayoutEffect(() => {
    // Follow navigation, never a late preview response or a jump within the same file.
    const previous = previousFile.current;
    previousFile.current = selectedFile;
    if (selectedFile) {
      if (previous !== selectedFile) back.current?.focus();
    } else if (previous && tree.current) {
      const item = [...tree.current.querySelectorAll<HTMLButtonElement>('button.nav')].find(
        (button) => button.title === previous,
      );
      // Clearing the selection can close the selected file's parent folders.
      for (let folder = item?.closest('details'); folder; folder = folder.parentElement?.closest('details'))
        folder.open = true;
      (item ?? tree.current.querySelector('input'))?.focus();
    }
  }, [selectedFile]);
  async function rescan() {
    if (!scan.begin()) return;
    failScan('');
    const cmd = { action: 'scan', key: key() } as const;
    try {
      const result = await request<{ index: number }>(cmd);
      if (!Number.isSafeInteger(result.index) || result.index <= index) throw Error('REVIEW');
      tools.refresh();
    } catch (e) {
      if (e instanceof NotSent) {
        failScan(e.message);
        error(e);
      } else {
        scan.track(cmd);
      }
    } finally {
      scan.finish();
    }
  }
  const systemUnavailable = en
    ? 'File access could not be verified. Check the local service and system components before trying again.'
    : '暂时无法核实文件读取权限。请检查本机服务与系统组件后重试。';
  // Even a jump within the same 200 rows waits for the read bound to this selection.
  const source = result?.selection === file ? result?.preview : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a manual refresh revalidates the current query.
  useEffect(() => {
    if (!index || previewing) return;
    let active = true;
    const load = async () => {
      const result = submitted
        ? await request<{ matches: Item[]; next: number | null }>({
            action: 'search',
            index,
            query: submitted,
            after: offset,
          }).then(({ matches, next }) => ({ items: matches, next }))
        : await request<Page<Item>>({ action: 'files', index, after: offset });
      if (active) setList({ ...result, offset, query: submitted });
    };
    void load().catch((e) => {
      if (!active) return;
      setList(undefined);
      error(e);
    });
    return () => {
      active = false;
    };
  }, [request, index, offset, submitted, error, refresh, previewing]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a manual refresh revalidates the same selection.
  useEffect(() => {
    reject('');
    if (!file || webOnly) {
      show(undefined);
      return;
    }
    let active = true;
    // File name matches carry line zero. Open the first page without
    // pretending that a text match selected a particular line.
    const first = file.line || 1;
    const after = Math.floor((first - 1) / 200) * 200;
    void request<Source>({ action: 'source', file: file.file, digest: file.digest, index, after })
      .then((x) => {
        if (!active) return;
        if (!matchesSource({ ...file, index }, after, first, x)) throw Error('CONFLICT');
        show({ selection: file, preview: { ...x, start: after } });
      })
      .catch((e: unknown) => {
        if (!active) return;
        jumpTarget.current = undefined;
        show(undefined);
        reject(e instanceof Error ? e.message : 'FAILED');
      });
    return () => {
      active = false;
    };
  }, [index, file, request, refresh, webOnly]);
  const positioned = useRef<Item | undefined>(undefined);
  useLayoutEffect(() => {
    if (jumpTarget.current?.item !== file) jumpTarget.current = undefined;
    if (!file) positioned.current = undefined;
    if (!source || !file?.line || positioned.current === file) return;
    positioned.current = file;
    const row = document.getElementById(prefix + 'line-' + file.line);
    const target = jumpTarget.current;
    if (target) {
      jumpTarget.current = undefined;
      // The user may have moved to another control while the read was in flight.
      if (document.activeElement !== document.body && document.activeElement !== target.trigger) return;
      row?.querySelector('button')?.focus({ preventScroll: true });
    }
    row?.scrollIntoView({ block: 'center' });
  }, [source, file, prefix]);
  if (webOnly && file && openTab)
    return (
      <WebPreview
        actions={actions}
        key={file.file + ':' + refresh}
        file={file}
        index={index}
        tools={tools}
        back={() => open(undefined)}
        code={() => openTab(file, false)}
      />
    );
  return (
    <section className={'files ' + (file ? 'reading' : '')}>
      <aside ref={tree}>
        <header>
          <h2>{webOnly ? (en ? 'Web preview' : '网页预览') : en ? 'Source' : '项目源码'}</h2>
          <button type="button" disabled={!tools.allow('chat') || scan.busy} onClick={() => void rescan()}>
            <Icon name="refresh" />
            {index ? (en ? 'Rescan' : '重新扫描') : en ? 'Scan' : '扫描'}
          </button>
        </header>
        <WorkingFolder name={tools.project.name} en={en} show={projects} />
        {webOnly && (
          <>
            <div className="preview-kind">
              <button type="button" aria-pressed={!templates} onClick={() => search(query.trim())}>
                {en ? 'HTML files' : 'HTML 文件'}
              </button>
              <button type="button" aria-pressed={templates} onClick={() => search('<html', true)}>
                {en ? 'JS / TS templates' : 'JS / TS 模板'}
              </button>
            </div>
            <p className="preview-guide">
              {templates
                ? en
                  ? 'Find HTML in scripts up to 64 KiB. Only static templates can be previewed.'
                  : '查找 64 KiB 以内源码中的 HTML。仅预览静态模板，不执行代码。'
                : en
                  ? 'Select an HTML page from this project. Scripts and external resources are disabled.'
                  : '选择项目里的 HTML 页面。静态预览已禁用脚本和外部资源。'}
            </p>
          </>
        )}
        {scan.unconfirmed && (
          <div data-intent={scan.unconfirmed.key} className="warning break" role="status">
            <p>
              {scan.receipt === 'checking'
                ? en
                  ? 'Scan still unconfirmed. Check the original scan.'
                  : '扫描结果仍待确认，请核查原扫描。'
                : en
                  ? 'No scan receipt. Check the original scan before rescanning.'
                  : '尚未取得扫描回执，请先核查原扫描。'}
            </p>

            <button type="button" disabled={scan.checking} onClick={() => void scan.inspectOriginal()}>
              {en ? 'Check original scan' : '核查原扫描'}
            </button>
          </div>
        )}
        {scan.receipt === 'accepted' && (
          <p role="status">
            {en ? 'Original scan accepted. Showing the current index.' : '原扫描已受理，目录按当前索引显示。'}
          </p>
        )}
        {scan.receipt === 'declined' &&
          !['CONFLICT', 'DENIED', 'UNAVAILABLE'].includes(scanFailure ?? '') && (
            <p className="warning" role="alert">
              {en
                ? 'Original scan declined. Check the workspace and size limits.'
                : '原扫描已拒绝，请核对工作区及容量上限。'}
            </p>
          )}
        {scanFailure === 'CONFLICT' && (
          <p className="warning" role="alert">
            {en
              ? 'A file changed or is in use. Close the writer and rescan.'
              : '文件有变化或被占用。请先解除占用，再重新扫描。'}
          </p>
        )}
        {scanFailure === 'UNAVAILABLE' && (
          <p className="warning" role="alert">
            {systemUnavailable}
          </p>
        )}
        {scanFailure === 'DENIED' && (
          <p className="warning" role="alert">
            {en
              ? 'Check project access, file permissions and links before scanning again.'
              : '请核对项目授权、文件权限与链接后再扫描。'}
          </p>
        )}
        <form
          autoComplete="off"
          className="search"
          hidden={templates}
          onSubmit={(e) => {
            e.preventDefault();
            search(query.trim());
          }}
        >
          <Icon name="search" />
          <input
            autoComplete="off"
            value={query}
            maxLength={128}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={en ? 'Search files or text' : '搜索文件或内容'}
            placeholder={en ? 'Search files or text' : '搜索文件或内容'}
          />
          <button type="submit" aria-label={en ? 'Run search' : '执行搜索'}>
            ↵
          </button>
        </form>
        {expired && (
          <p className="warning" role="status">
            {en
              ? 'Source location expired. Select a current file.'
              : '源码定位已失效，请从当前索引重新选择。'}
          </p>
        )}
        {!index ? (
          <Empty icon="folder">
            {en ? 'Scan the authorized workspace first.' : '先扫描已获准的项目，建立本地索引。'}
          </Empty>
        ) : (
          list && (
            <>
              <p className="muted">
                {en ? 'Index' : '索引'} v{index} ·{' '}
                {templates ? (en ? 'Templates' : '页面模板') : submitted || (en ? 'Files' : '文件')}
              </p>
              {(offset > 0 || list.next !== null) && (
                <small>
                  {en ? 'Partial index · starts at ' : '仅显示当前页 · 起始位置 '}
                  {offset + 1}
                </small>
              )}
              {submitted && !templates && (
                <small>
                  {en
                    ? 'Names and first text match per readable file up to 64 KiB.'
                    : '匹配文件名及每个可读文件的首处文本，正文范围限 64 KiB 以内文件。'}
                </small>
              )}
              <FileTree
                items={rows ?? []}
                selected={file}
                choose={open}
                openTab={openTab}
                en={en}
                webOnly={webOnly}
                flat={!!submitted}
              />
              {!rows?.length && (
                <Empty icon="search">
                  {templates
                    ? en
                      ? 'No templates on this page.'
                      : '本页没有匹配的模板。'
                    : webOnly
                      ? en
                        ? 'No HTML here. Add an HTML file and rescan, or check the next page.'
                        : '本页没有 HTML。可添加 .html 文件后重新扫描，或翻页查找。'
                      : en
                        ? 'No matches in this page'
                        : '本页未匹配'}
                </Empty>
              )}
              <footer>
                {offset > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      move(pages.at(-1) ?? 0);
                      track(pages.slice(0, -1));
                    }}
                  >
                    ← {en ? 'Previous' : '上一页'}
                  </button>
                )}
                {list.next !== null && (
                  <button
                    type="button"
                    onClick={() => {
                      track([...pages, offset]);
                      move(list.next ?? 0);
                    }}
                  >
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
            {!index
              ? en
                ? 'Scan the working folder to browse its files.'
                : '扫描当前工作目录后即可浏览项目文件。'
              : en
                ? 'Select a file to inspect its symbols and lines.'
                : '选择文件查看符号和行号，可按行添加到对话。'}
          </Empty>
        ) : (
          <>
            <header>
              <button
                type="button"
                ref={back}
                aria-label={en ? 'Back to files' : '返回文件列表'}
                onClick={() => open(undefined)}
              >
                ←
              </button>
              <details className="source-path" key={file.file}>
                <summary>
                  <b>{file.file}</b>
                </summary>
                <p dir="auto">{file.file}</p>
              </details>
              {openTab &&
                (webDocument(file) ||
                  (templateFile(file) && source && templateStart.test(source.items.join('\n')))) && (
                  <button type="button" onClick={() => openTab(file, true)}>
                    <Icon name="globe" size={14} />
                    {en ? 'Preview' : '预览网页'}
                  </button>
                )}
              {actions}
            </header>
            {unreadable && (
              <p className="warning" role="alert">
                {unreadable === 'UNAVAILABLE'
                  ? systemUnavailable
                  : unreadable === 'DENIED'
                    ? en
                      ? 'Content unavailable. Binary, invalid or restricted text cannot be displayed.'
                      : '内容不可读。二进制、编码异常或受保护文本不提供预览。'
                    : unreadable === 'BUDGET'
                      ? en
                        ? 'This file exceeds the preview limit.'
                        : '文件超过预览上限。'
                      : unreadable === 'CONFLICT'
                        ? en
                          ? 'File changed or in use. Check the file and rescan.'
                          : '文件有变化或被占用。请核对后重新扫描。'
                        : en
                          ? 'Could not load the preview. Check the local service.'
                          : '未能读取预览，请检查本机服务。'}
                {!['BUDGET', 'DENIED', 'CONFLICT'].includes(unreadable) && (
                  <button type="button" className="outline" onClick={() => open({ ...file })}>
                    {en ? 'Reload preview' : '重新读取预览'}
                  </button>
                )}
              </p>
            )}
            {source && (
              <>
                <div className="toolbar">
                  <select
                    autoComplete="off"
                    aria-label={en ? 'Local symbol hints' : '本地语法提示'}
                    value=""
                    onChange={(e) => {
                      if (e.target.value) jump({ ...file, line: Number(e.target.value) });
                    }}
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
                  <small>{en ? '↑ ↓ to move · Enter to quote' : '↑ ↓ 选行 · 回车引用'}</small>
                </div>
                <QuoteRange
                  key={file.file + ':' + file.line}
                  source={source}
                  index={index}
                  initial={file.line || 1}
                  open={jump}
                  attach={attach}
                  en={en}
                />
                <SourceLines
                  prefix={prefix}
                  key={'lines:' + file.file + ':' + file.line}
                  source={source}
                  index={index}
                  selected={file.line}
                  attach={attach}
                  en={en}
                />
                <footer>
                  <button
                    type="button"
                    aria-label={en ? 'Previous lines' : '上一页源码'}
                    disabled={!source.start}
                    onClick={() => jump({ ...file, line: source.start - 199 })}
                  >
                    ←
                  </button>{' '}
                  L{source.start + 1}–{source.start + source.items.length} / {source.total}
                  <button
                    type="button"
                    aria-label={en ? 'Next lines' : '下一页源码'}
                    disabled={source.next === null}
                    onClick={() => jump({ ...file, line: (source.next ?? 0) + 1 })}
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

export function Inbox({
  tools,
  epoch,
  decisions,
  returnToChat,
  initial = 0,
  cursor = 0,
  source,
}: {
  initial?: number;
  cursor?: number;
  source?: (run: string) => import('react').ReactNode;
  tools: Tools;
  epoch: number;
  decisions: ReturnType<typeof useApprovalDecisions>;
  returnToChat: RefObject<HTMLButtonElement | null>;
}) {
  const { request, error, lang: en } = tools;
  const heading = useRef<HTMLHeadingElement>(null);
  const deciding = useRef<string | undefined>(undefined);
  const { revision: version, receipt, entries } = decisions;
  const [verified, preview] = useState<{ scope: ModelScope; version: number; epoch: number }>();
  const scope = verified?.version === version && verified.epoch === epoch ? verified.scope : undefined;
  const [expired, expire] = useState(false);
  const [page, update] = useState<Page<Approval>>(),
    [pos, set] = useState({ after: initial, watermark: cursor });
  useEffect(() => {
    if (!epoch) return;
    let alive = true;
    let timer: number | undefined;
    void request<Page<Approval>>({ action: 'inbox', ...pos })
      .then(async (x) => {
        if (!alive) return;
        update(x);
        preview(undefined);
        expire(false);
        const row = x.items[0];
        if (!row) return;
        const { expires } = row;
        timer = window.setTimeout(
          () => {
            if (alive) expire(true);
          },
          Math.max(0, expires - Date.now()),
        );
        const s = await checkedScope(request, row);
        if (!alive) return;
        preview({ scope: s, version, epoch });
      })
      .catch((e) => {
        if (!alive) return;
        preview(undefined);
        if (pos.after) set({ after: 0, watermark: 0 });
        else error(e);
      });
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [pos, epoch, request, error, version]);
  const a = cursor && page?.cursor !== cursor ? undefined : page?.items[0];
  useLayoutEffect(() => {
    // The event refresh can arrive before the decision's reply. Only move
    // focus if the submitted card disappeared and the user didn't move away.
    if (!deciding.current || deciding.current === a?.id) return;
    deciding.current = undefined;
    if (document.activeElement !== document.body || document.hidden) return;
    if (a) {
      // The scroller can still be at the previous card's footer. Native
      // focus scrolling alone can leave the new heading above the viewport.
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    } else returnToChat.current?.focus();
  }, [a, returnToChat]);
  const pending = (
    <>
      {[...entries.values()].map((item) => (
        <div className="wrap warning" key={item.key} data-intent={item.key} role="status">
          <span>
            {item.decision === 'approve' ? (en ? 'Approve once' : '仅批准本次') : en ? 'Reject' : '拒绝'}
            {' · '}
            {item.state === 'sending'
              ? en
                ? 'Sending decision…'
                : '正在提交决定…'
              : en
                ? 'Decision unconfirmed'
                : '决定待核查'}
          </span>
          {item.state !== 'sending' && (
            <button
              type="button"
              data-testid="approval-lookup"
              disabled={item.state === 'checking'}
              onClick={() => void decisions.inspect(item.approval)}
            >
              {en ? 'Check original decision' : '核查原决定'}
            </button>
          )}
        </div>
      ))}
      {receipt && (
        <div className="wrap warning" role="status">
          {en ? 'Decision request' : '决定请求'}
          <Status state={receipt.state} en={en} />
        </div>
      )}
    </>
  );
  if (!a || !page)
    return (
      <>
        {pending}
        {!source && <Empty icon="shield">{en ? 'No requests awaiting approval' : '暂无待审批操作'}</Empty>}
      </>
    );
  return (
    <section className="contents">
      {pending}
      <div className="bar">
        <h2 ref={heading} tabIndex={-1}>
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
      {source?.(a.run)}
      <p className="warning">
        {a.provider} · {a.model} · {en ? 'Expires' : '到期'} {when(a.expires)}
      </p>
      {expired ? (
        <p role="alert" className="warning">
          {en ? 'Approval expired' : '已过期，不能继续审批'}
        </p>
      ) : scope ? (
        <BudgetView scope={scope} en={en} />
      ) : (
        <p role="status">{en ? 'Scope not verified.' : '尚未核实披露和额度。'}</p>
      )}
      <h3>{en ? 'Request text, including referenced context' : '请求正文及引用内容'}</h3>
      <pre>{requestText(a.prompt, en)}</pre>
      <ApprovalScope value={a.scope} en={en} />
      <footer>
        {(['reject', 'approve'] as const).map((decision) => (
          <Confirm
            key={decision + a.id + a.revision + a.digest}
            title={en ? 'Confirm this decision' : '确认本次决定'}
            primary={decision === 'approve'}
            label={decision === 'approve' ? (en ? 'Approve once' : '仅批准本次') : en ? 'Reject' : '拒绝'}
            disabled={
              !a.run ||
              decisions.controlling(a.run) ||
              entries.has(a.id) ||
              !scope ||
              expired ||
              !tools.allow('approval') ||
              a.expires <= Date.now()
            }
            run={async () => {
              if (!scope || Date.now() >= a.expires) {
                expire(true);
                return;
              }
              deciding.current = a.id;
              await decisions.decide(a.run, {
                decision,
                approval: a.id,
                revision: a.revision,
                digest: a.digest,
              });
            }}
          >
            <p>
              {scope?.model?.origin} · {a.model} · {when(a.expires)}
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
  const [trace, openTrace] = useState<{ row: Task; focus: string; cursor: number }>();
  const [filter, search] = useState('');
  const [offset, move] = useState(0),
    [data, set] = useState<{ offset: number; view: View }>(),
    [failed, fail] = useState(false),
    [attempt, retry] = useState(0);
  const v = data?.offset === offset ? data.view : undefined;
  const { request, error, lang: en } = tools;
  const matches = v?.items.filter((t) =>
    [taskName(t.profile, en, t.dependencies?.workstream), label(t.state, en)].some((s) =>
      s.toLowerCase().includes(filter.trim().toLowerCase()),
    ),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt repeats the current page read.
  useEffect(() => {
    if (!epoch) return;
    let ok = true;
    fail(false);
    void request<View>({ action: 'organization', after: offset })
      .then((view) => {
        if (ok) set({ offset, view });
      })
      .catch((e) => {
        if (!ok) return;
        set(undefined);
        fail(true);
        error(e);
      });
    return () => {
      ok = false;
    };
  }, [request, offset, epoch, error, attempt]);
  return (
    <section className="contents">
      <div className="bar">
        <h2>{compact ? (en ? 'Tasks' : '项目任务') : en ? 'Orchestration' : 'OWA 执行视图'}</h2>
        <span className="spacer" />
        <small>
          {v?.total ?? '—'} {en ? 'tasks' : '项任务'}
        </small>
      </div>
      {trace &&
        v &&
        (v.cursor === trace.cursor ? (
          <Trace
            origin={trace.row}
            cursor={trace.cursor}
            focus={trace.focus}
            choose={choose}
            en={en}
            request={request}
            close={() => openTrace(undefined)}
          />
        ) : (
          <div className="warning">
            {en ? 'Snapshot changed. Reopen the task.' : '任务快照已更新，请重新打开。'}
            <button type="button" onClick={() => openTrace(undefined)}>
              {en ? 'Back to list' : '返回任务列表'}
            </button>
          </div>
        ))}
      {failed ? (
        <p role="alert" className="warning">
          {en ? 'Could not load tasks.' : '任务读取失败。'}
          <button type="button" onClick={() => retry((n) => n + 1)}>
            {en ? 'Try again' : '重新读取'}
          </button>
        </p>
      ) : (
        !v && <p aria-live="polite">{en ? 'Loading tasks…' : '正在同步任务…'}</p>
      )}
      {v && !v.items.length && (
        <Empty icon="graph">
          {en
            ? 'No reported tasks yet. Guest progress appears on sync.'
            : '暂无已回传的工程任务，隔离环境进度以同步结果为准。'}
        </Empty>
      )}
      {!trace && !!v?.items.length && (
        <input
          autoComplete="off"
          className="filter"
          type="search"
          aria-label="Filter tasks"
          placeholder={en ? 'Find a task, role or state on this page' : '本页筛选任务、角色或状态'}
          value={filter}
          onChange={(e) => search(e.target.value)}
        />
      )}
      {!trace && !!v?.items.length && !matches?.length && (
        <p role="status">{en ? 'No matches on this page.' : '本页没有符合条件的任务。'}</p>
      )}
      {!trace &&
        v &&
        matches?.map((t) => (
          <article
            className="record"
            key={t.run + '/' + t.id}
            data-task={t.id}
            data-generation={t.generation}
          >
            <div className="bar">
              <Icon name="graph" />
              <strong>{taskName(t.profile, en, t.dependencies?.workstream)}</strong>
              <span className="spacer" />
              <Status state={t.state} en={en} />
            </div>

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
                <div className="chain">
                  {t.dependencies.requires.map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => openTrace({ row: t, focus: id, cursor: v.cursor })}
                    >
                      {taskName(v.items.find((d) => d.run === t.run && d.id === id)?.profile ?? '', en)} ↦
                    </button>
                  ))}
                  {!t.dependencies.requires.length && (
                    <small>{en ? 'No prerequisites' : '无前置依赖'} ↦</small>
                  )}
                  <b>{taskName(t.profile, en)}</b>
                  <button type="button" onClick={() => openTrace({ row: t, focus: t.id, cursor: v.cursor })}>
                    {en ? 'Trace dependencies' : '追踪依赖'}
                  </button>
                </div>
              </div>
            ) : (
              <p className="muted">
                {en ? 'Dependencies unavailable in this record' : '历史记录未包含依赖视图'}
              </p>
            )}
            {v.workers
              .filter((w) => w.taskId === t.id && w.run === t.run)
              .map((w) => (
                <div className="node" key={w.id} data-worker={w.id} data-generation={w.generation}>
                  {w.generation !== t.generation
                    ? en
                      ? 'Previous work session'
                      : '此前的工作会话'
                    : en
                      ? 'Current work session'
                      : '当前工作会话'}
                  <Status state={w.state} en={en} />
                </div>
              ))}
          </article>
        ))}
      {v && !trace && (
        <>
          <footer>
            {offset > 0 && (
              <button
                type="button"
                aria-label={en ? 'Previous tasks' : '上一页任务'}
                onClick={() => move(Math.max(0, offset - 32))}
              >
                ←
              </button>
            )}
            <small>
              {v.total ? offset + 1 : 0}–{offset + v.items.length} / {v.total}
            </small>
            {v.next !== null && (
              <button
                type="button"
                aria-label={en ? 'Next tasks' : '下一页任务'}
                onClick={() => move(v.next ?? 0)}
              >
                →
              </button>
            )}
          </footer>
          <details>
            <summary>{en ? 'Interventions and handoff evidence' : '介入、交接与验收事实'}</summary>
            <WorkSummary value={v.cases} en={en} />
          </details>
        </>
      )}
    </section>
  );
}
type Delivery = ReturnType<typeof useDelivery>;

function DeliveryNotice({ delivery, en }: { delivery: Delivery; en: boolean }) {
  const active = delivery.sending || delivery.checking;
  const heading = useReceiptHeading(active);
  const { unconfirmed, receipt } = delivery;
  return (
    <>
      <h3 ref={heading} tabIndex={-1} className="delivery-heading">
        {en ? 'Delivery and receipts' : '交付与单据'}
      </h3>
      {(unconfirmed || active || receipt) && (
        <div
          className="delivery-receipt"
          role="status"
          data-intent={unconfirmed?.key}
          data-reference={delivery.reference}
        >
          {unconfirmed ? (
            <>
              <p>
                {receipt === 'checking'
                  ? en
                    ? 'Still unconfirmed. Do not resubmit.'
                    : '交付请求仍待核查，请勿重复提交。'
                  : en
                    ? 'No reply. Check the original request before continuing.'
                    : '未收到明确回执，请先核查原交付请求。'}
              </p>
              <span>
                {unconfirmed.action === 'prepare'
                  ? en
                    ? 'Prepare receipt'
                    : '准备单据'
                  : en
                    ? 'Confirm changes'
                    : '确认操作'}
              </span>

              <button
                type="button"
                className="outline"
                disabled={active}
                onClick={() => void delivery.inspectOriginal()}
              >
                {en ? 'Check original delivery request' : '核查原交付请求'}
              </button>
            </>
          ) : active ? (
            <p>{en ? 'Waiting for a receipt…' : '正在等待交付回执…'}</p>
          ) : receipt === 'accepted' ? (
            <p>
              {en
                ? 'Request accepted. Check the receipt for the actual outcome.'
                : '原交付请求已受理，实际结果请核对单据。'}{' '}
            </p>
          ) : (
            <p>
              {delivery.reason === 'CONFLICT'
                ? en
                  ? 'Request declined. Check the receipt, changed files and Git index before continuing.'
                  : '原交付请求已拒绝。请先核对单据、文件变动与暂存区。'
                : en
                  ? 'Request declined. Check the latest state before continuing.'
                  : '原交付请求已拒绝，请先核对最新状态。'}
            </p>
          )}
        </div>
      )}
    </>
  );
}
function TicketView({
  tools,
  delivery,
  stale,
  ticket: t,
  review,
  epoch,
}: {
  tools: Tools;
  delivery: Delivery;
  stale: boolean;
  ticket: Ticket;
  review?: Review;
  epoch: number;
}) {
  const { request, error, lang: en } = tools;
  const expired = useDeadline(t.state === 'pending' ? t.expires : undefined);
  const [checked, setChecked] = useState<{ epoch: number; value: Review }>();
  useEffect(() => {
    if (review || t.state !== 'pending' || expired || !epoch) return;
    let current = true;
    void request<Review>({ action: 'review', run: t.run })
      .then((value) => {
        if (current) setChecked({ epoch, value });
      })
      .catch((e) => {
        if (current) error(e);
      });
    return () => {
      current = false;
    };
  }, [epoch, request, error, review, t.run, t.state, expired]);
  const source = review ?? (checked?.epoch === epoch ? checked.value : undefined);
  const hint = deliveryHint(source?.delivery);
  const canApprove =
    source?.eligible === true &&
    !!hint &&
    hint.pendingUntil >= t.expires &&
    hint.kinds.includes(t.kind) &&
    t.project === tools.project.id &&
    t.trust === tools.project.trust &&
    source.decision.id === t.run &&
    source.decision.base === t.base &&
    source.decision.candidate === t.candidate &&
    source.proof?.candidate === t.candidate &&
    source.proof.state === 'passed' &&
    !!source.proof.digest;
  const label = {
    apply: en ? 'Apply' : '写回',
    undo: en ? 'Undo' : '撤销',
    commit: en ? 'Local commit' : '本地提交',
  }[t.kind];
  return (
    <article className="record" data-ticket={t.id}>
      <div className="bar">
        <b>{label}</b>
        <span className="spacer" />
        <Status en={en} state={unresolved(t) ? 'review' : expired ? 'expired' : t.state} />
      </div>
      {unresolved(t) && (
        <p className="warning" role="status">
          {en
            ? 'Outcome unconfirmed. Check this receipt and the files locally before settling. Do not repeat the operation.'
            : '交付结果未确认。请按原单据核查文件及提交，在本机核销前不要重复操作。'}
        </p>
      )}
      <p className="muted break">
        {t.files.join(' · ')}
        {t.branch && ' · ' + t.branch}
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
                disabled={
                  expired ||
                  delivery.busy ||
                  stale ||
                  (decision === 'approve' && !canApprove) ||
                  !tools.allow(t.kind === 'commit' ? 'git' : 'delivery')
                }
                run={async () => {
                  if (t.expires <= Date.now() || (decision === 'approve' && !canApprove)) return;
                  await delivery.submit({
                    action: 'confirm',
                    decision,
                    ticket: t.id,
                    digest: t.digest,
                    key: key(),
                  });
                }}
              >
                {expired && (
                  <p role="status" className="warning">
                    {en ? 'This receipt has expired.' : '单据已过期，不能继续确认。'}
                  </p>
                )}
                <TicketSummary ticket={t} en={en} />
              </Confirm>
            ))}
          </footer>
        </>
      )}
      {!stale && <InspectTicket key={epoch + '/' + t.digest} tools={tools} id={t.id} original={t} />}
    </article>
  );
}
function deliveryGuidance(en: boolean, pending: boolean, kinds: Ticket['kind'][], review: Review) {
  if (pending)
    return en
      ? 'A receipt is still pending. Check the original in Recovery before starting another action.'
      : '还有单据待决定。请先到“核查与恢复”查看原单。';
  if (review.create && kinds.includes('apply') && review.proof?.state !== 'passed')
    return en
      ? 'Review the new file, then verify it again to enable writing.'
      : '核对新文件内容后，点「复验原候选」。通过后即可准备写回。';
  if (review.create && kinds.includes('apply'))
    return en
      ? 'Confirm to create the new file. Existing files will never be overwritten.'
      : '确认写回后创建新文件，已有同名文件不会被覆盖。';
  if (review.create && kinds.includes('undo'))
    return en
      ? 'Undo removes the new file only if it has not changed.'
      : '新文件已写回。撤销将删除本次创建的文件，文件有改动时会阻止撤销。';
  if (review.create && review.tickets.some((t) => t.state === 'restored'))
    return en
      ? 'Creation undone. Start a new build to create a file.'
      : '已撤销新建文件。可以回到会话重新构建。';
  if (!kinds.length)
    return en
      ? 'Delivery is unavailable. Check the original receipt and local service before continuing.'
      : '交付暂不可用。请先核查原单据和本机服务。';
  if (kinds.includes('apply'))
    return en
      ? 'Undo and local commit are available only after writing the files.'
      : '写回后才能撤销或本地提交。';
  return en
    ? 'Already written. Review the files before undoing or committing locally.'
    : '已写回。请核对文件后再撤销或本地提交。';
}

export function ReviewPane({
  closeInspector,
  tools,
  delivery,
  run,
  epoch,
  attach,
  evidence = false,
  readOnly = false,
}: {
  readOnly?: boolean;
  closeInspector: RefObject<HTMLButtonElement | null>;
  tools: Tools;
  delivery: Delivery;
  run: string;
  epoch: number;
  attach: (anchor: ChangeAnchor) => void;
  evidence?: boolean;
}) {
  const { request, error, refresh, lang: en } = tools;
  const [page, set] = useState<{ review: Review; revision: number; epoch: number }>();
  // The parent is keyed by project, trust and host generation. Preserve this
  // run's layout and receipts while a refresh is pending. Only fresh data can
  // enable a quote, verification or delivery. Failed reads clear the old page.
  const v = epoch && page?.review.decision.id === run ? page.review : undefined;
  const revision = delivery.revision;
  const stale = page?.revision !== revision || page.epoch !== epoch;
  useEffect(() => {
    if (!epoch) return;
    if (!run) return;
    let ok = true;
    void request<Review>({ action: 'review', run })
      .then((x) => {
        if (ok) set({ review: x, revision, epoch });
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
  }, [request, error, run, epoch, revision]);
  const hint = deliveryHint(v?.delivery);
  const deadline = stale ? undefined : hint?.pendingUntil || undefined;
  const elapsed = useDeadline(deadline);
  // The browser clock can request a read, never release a host hold.
  useEffect(() => {
    if (elapsed && deadline) refresh();
  }, [elapsed, deadline, refresh]);
  if (!run || !v || v.decision.id !== run)
    return (
      <Empty icon={evidence ? 'shield' : 'diff'}>
        {en ? 'Select a verified candidate from the conversation.' : '在对话中选择已验证的候选版本。'}
      </Empty>
    );
  const { proof, decision, changes } = v;
  const candidate = decision.candidate;
  // A provider interruption or explicit cancellation can be retried with the
  // same immutable candidate. A recorded test failure is a real result and
  // must remain read-only until the user requests a new build.
  const retryableProof =
    !!proof && ['failed', 'cancelled'].includes(proof.state) && proof.test?.status !== 'failed';
  const blocked = readOnly || delivery.busy || stale || v.tickets.some(unresolved);
  const pending = !!deadline || v.tickets.some((t) => t.state === 'pending' && t.expires > Date.now());
  const committed = v.tickets.some((t) => t.state === 'committed');
  const kinds = hint?.kinds ?? [];
  return (
    <section className="contents">
      <div className="bar">
        <b>{en ? 'Proposed changes' : '本次修改'}</b>
        {stale && <small role="status">{en ? 'Checking for updates…' : '正在核对最新结果…'}</small>}
        <span className="spacer" />
        <small>
          {changes.length} {en ? 'files' : '个文件'}
        </small>
      </div>

      {v.create && (
        <p>
          {changes.length
            ? en
              ? 'New file'
              : '新增文件'
            : en
              ? 'No usable content generated. Try a smaller task in Super or Work.'
              : '未生成可用内容，请缩小需求后重新构建。'}{' '}
          <code>{v.create}</code>
        </p>
      )}
      {evidence ? (
        <TestSummary review={v} en={en} />
      ) : (
        <Changes
          key={run + ':' + candidate}
          changes={changes}
          link={{ run, base: decision.base, candidate }}
          en={en}
          attach={!stale && tools.allow('chat') ? attach : undefined}
        />
      )}
      {proof && (
        <p className="bar">
          {en ? 'Recheck' : '再次检查'} <Status state={proof.state} en={en} />{' '}
        </p>
      )}
      {proof?.state === 'failed' && proof.test?.status === 'failed' && (
        <p role="alert" className="warning">
          {en
            ? `The pinned test failed with exit code ${proof.test.exit}. Write-back is blocked. Request a correction in Super or Work, then verify the new candidate.`
            : `原测试未通过，退出码 ${proof.test.exit}。已阻止写回。可用 Super 或 Work 请求修正，再复验新候选。`}
        </p>
      )}
      {!readOnly && v.eligible && changes.length > 0 && (!proof || retryableProof) ? (
        <footer>
          <Confirm
            key={candidate}
            focusAfterSubmit={closeInspector}
            label={en ? 'Verify again' : '复验原候选'}
            title={en ? 'Run the pinned suite' : '使用原验证套件'}
            disabled={blocked || pending || committed || !kinds.includes('apply') || !tools.allow('approval')}
            run={async () => {
              await delivery.submit({ action: 'verify', run, key: key(), candidate });
            }}
          >
            <p>{changes.map((change) => change.file).join(' · ')}</p>
            <p>
              {retryableProof
                ? en
                  ? 'The previous check did not settle. Retry the same pinned suite. No candidate bytes will change.'
                  : '上次复验没有完成。可以重试同一固定测试，不会改变候选文件。'
                : en
                  ? 'Approve the original test suite in chat. The files will stay unchanged.'
                  : '提交后可在会话中允许再次运行原测试，文件内容不会改变。'}
            </p>
          </Confirm>
        </footer>
      ) : (
        <div role="status">
          {(readOnly || !v.eligible || !changes.length || committed) && (
            <p>{en ? 'Read only' : '只读记录'}</p>
          )}
          {!v.eligible && changes.length > 0 && (
            <p className="muted">
              {en
                ? 'This review is outside the delivery window or lacks build evidence. Check the tool trace and the original receipt before continuing.'
                : '此评审已超出可交付范围，或构建证据不完整。请先核对工具轨迹和原单据。'}
            </p>
          )}
        </div>
      )}
      {(delivery.unconfirmed ||
        v.tickets.length > 0 ||
        (v.eligible && changes.length > 0 && proof?.state === 'passed')) && (
        <DeliveryNotice delivery={delivery} en={en} />
      )}
      {v.eligible && changes.length > 0 && !committed && !blocked && (
        <p className="muted" role="status">
          {deliveryGuidance(en, pending, kinds, v)}
        </p>
      )}
      {!readOnly &&
        v.eligible &&
        changes.length > 0 &&
        proof?.state === 'passed' &&
        proof.digest &&
        proof.candidate === candidate &&
        !committed && (
          <footer>
            {(['apply', 'undo', 'commit'] as const)
              .filter((kind) => !v.create || kinds.includes(kind))
              .map((kind) => (
                <button
                  type="button"
                  className="outline"
                  key={kind}
                  disabled={
                    blocked ||
                    pending ||
                    !kinds.includes(kind) ||
                    !tools.allow(kind === 'commit' ? 'git' : 'delivery')
                  }
                  onClick={() =>
                    void delivery.submit({
                      action: 'prepare',
                      kind,
                      key: key(),
                      candidate,
                      run,
                      proof: proof.digest ?? '',
                    })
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
      {!readOnly &&
        v.tickets
          .toReversed()
          .map((t) => (
            <TicketView
              key={t.id + t.digest + t.state}
              tools={tools}
              delivery={delivery}
              stale={stale}
              ticket={t}
              review={v}
              epoch={epoch}
            />
          ))}
    </section>
  );
}
type DiagnosticRun = {
  id: string;
  session: string;
  mode: import('./channel.js').Run['mode'];
  state: string;
  reason?: string;
};
type Diagnostics = { checkpoint?: unknown; unresolved?: DiagnosticRun[] };
export function Recovery({
  tools,
  epoch,
  delivery,
  openChat,
  board,
  selected,
}: {
  board: Board | undefined;
  selected: Link | undefined;
  tools: Tools;
  epoch: number;
  delivery: Delivery;
  openChat: (session: string, run: string) => void;
}) {
  const { trust } = tools.project;
  const revision = delivery.revision;
  type RecoveryPage = RecentPage & { tickets: Ticket[] };
  const [data, set] = useState<
    RecoveryPage & { revision: number; epoch: number; diagnostics: Diagnostics }
  >();
  const { request, error, lang: en } = tools;
  useEffect(() => {
    if (!epoch) return;
    let live = true;
    void Promise.all([
      request<Diagnostics>({ action: 'diagnostics' }),
      request<RecoveryPage>({ action: 'recent', after: 0 }),
    ])
      .then(([diagnostics, v]) => {
        if (!live) return;
        if (!validRecent(v, 0, trust) || !Array.isArray(v.tickets)) throw Error('REVIEW');
        if (!diagnostics || typeof diagnostics !== 'object' || !Array.isArray(diagnostics.unresolved))
          throw Error('REVIEW');
        set({ ...v, diagnostics, revision, epoch });
      })
      .catch((reason) => {
        if (live) error(reason);
      });
    return () => {
      live = false;
    };
  }, [epoch, request, error, revision, trust]);
  const unresolved =
    data?.diagnostics.unresolved?.filter((r) => engineeringMode(r.mode) || !board?.recovery) ?? [];
  return (
    <section className="contents">
      <h2>{en ? 'Verification & recovery' : '核查与恢复'}</h2>
      <p>
        {en
          ? 'Check the original receipt after a disconnect. Resolve uncertain results locally.'
          : '断线后按原单据核查。未知效果请在本机核销，避免重复操作。'}
      </p>
      <DeliveryNotice delivery={delivery} en={en} />
      {selected && board && (
        <div className="wrap">
          <button type="button" className="primary" onClick={() => board.inspect(selected)}>
            {en ? 'Inspect original run' : '查看原运行记录'}
          </button>
          <button type="button" className="outline" onClick={() => openChat(selected.session, selected.run)}>
            {en ? 'Open source chat' : '定位原消息'}
          </button>
        </div>
      )}
      {!!unresolved.length && (
        <section className="recovery-runs">
          <h3>{en ? 'Runs to check' : '待核查的运行'}</h3>
          {unresolved.map((item) => (
            <div className="wb-row" key={item.id}>
              <span>
                <b>
                  {engineeringMode(item.mode)
                    ? en
                      ? 'Build outcome unconfirmed'
                      : '工程结果待核查'
                    : en
                      ? 'Reply interrupted'
                      : '回复中断'}
                </b>
                <small>{board && title(board, item.session)}</small>
              </span>
              <button type="button" className="outline" onClick={() => openChat(item.session, item.id)}>
                {en ? 'Open source chat' : '定位原消息'}
              </button>
            </div>
          ))}
        </section>
      )}
      {board?.recovery && <InterruptedTurns c={board} />}
      {data?.tickets.map((t) => (
        <TicketView
          tools={tools}
          key={t.id + t.state}
          delivery={delivery}
          stale={data.revision !== revision || data.epoch !== epoch}
          ticket={t}
          epoch={epoch}
        />
      ))}
      {data?.diagnostics && (
        <p className="muted">
          {data.diagnostics.checkpoint
            ? en
              ? 'Local recovery checkpoint available.'
              : '已保存本地恢复点。'
            : en
              ? 'No saved recovery checkpoint.'
              : '暂时没有可用的本地恢复点。'}
        </p>
      )}
      {data && data.epoch === epoch && data.revision === revision && (
        <RecentIntents key={epoch + '/' + revision} initial={data} tools={tools} />
      )}
    </section>
  );
}
