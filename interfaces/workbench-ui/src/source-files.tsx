import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Anchor, SourceItem as Item, Page, SourcePage, Tools } from './channel.js';
import { key, matchesSource, NotSent } from './channel.js';
import { WorkingFolder } from './projects.js';
import type { useOperationReceipt } from './receipt.js';
import { Empty, Icon } from './ui.js';
import { templateFile, templateStart, WebPreview, webDocument } from './web-preview.js';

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
  scroll?: number | undefined;
  onRead?: (top: number) => void;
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
  scroll,
  onRead,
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
  scroll: number | undefined;
  onRead: ((top: number) => void) | undefined;
  selected: number | undefined;
  attach: (ref: Anchor) => void;
  en: boolean;
}) {
  const first = source.start + 1;
  const last = source.start + source.items.length;
  const [cursor, move] = useState(selected || first);
  const viewport = useRef<HTMLElement>(null);
  const initial = useRef(scroll);
  useLayoutEffect(() => {
    if (viewport.current && initial.current !== undefined) viewport.current.scrollTop = initial.current;
    initial.current = undefined;
  }, []);
  return (
    <section
      ref={viewport}
      onScroll={(event) => {
        if (event.currentTarget.clientHeight)
          onRead?.(Math.max(0, Math.round(event.currentTarget.scrollTop)));
      }}
      className="code"
      aria-label={en ? 'Quote a source line' : '引用源码行'}
    >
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
  scroll,
  onRead,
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
  scroll?: number | undefined;
  onRead?: (top: number) => void;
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
    if (scroll !== undefined) return;
    const row = document.getElementById(prefix + 'line-' + file.line);
    const target = jumpTarget.current;
    if (target) {
      jumpTarget.current = undefined;
      // The user may have moved to another control while the read was in flight.
      if (document.activeElement !== document.body && document.activeElement !== target.trigger) return;
      row?.querySelector('button')?.focus({ preventScroll: true });
    }
    row?.scrollIntoView({ block: 'center' });
  }, [source, file, prefix, scroll]);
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
                  scroll={scroll}
                  onRead={onRead}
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
