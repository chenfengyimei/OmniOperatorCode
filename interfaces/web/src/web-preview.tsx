import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { matchesSource, type Request, type SourceItem, type SourcePage, type Tools } from './channel.js';
import { describe, Icon } from './ui.js';

const previewBytes = 256 * 1024;
const previewLines = 2000;
export const webDocument = (item: SourceItem) => /\.html?$/i.test(item.file);
export const templateFile = (item: SourceItem) => /\.[cm]?[jt]s$/i.test(item.file);
export const templateStart = /`\s*(?=<!doctype\s+html\b|<html\b)/i;

// Extract a complete, literal HTML document. No JS parser, module import or
// expression evaluation. Only one simple, local stylesheet constant is supported.
function staticTemplate(text: string) {
  const start = templateStart.exec(text);
  if (!start) throw Error('TEMPLATE');
  const end = text.indexOf('`', start.index + 1);
  if (end < 0) throw Error('TEMPLATE');
  let html = text.slice(start.index + 1, end);
  if (!/<html\b/i.test(html) || !/<\/html>\s*$/i.test(html)) throw Error('TEMPLATE');
  const style = /<style>\s*\$\{([a-z_$][\w$]*)\}\s*<\/style>/i.exec(html);
  if (style) {
    for (const line of text.split('\n')) {
      const value = /^\s*const\s+([\w$]+)\s*=\s*(['"`])((?:(?!\2)[^\\])*)\2;?\s*$/.exec(line);
      if (value && value[1] === style[1]) {
        html = html.replace(style[0], () => '<style>' + value[3] + '</style>');
        break;
      }
    }
  }
  if (/\$\{/.test(html)) throw Error('TEMPLATE');
  return html;
}

// WB15 still verifies each page against the original index, file and digest.
// Never render a partial document, or join pages from two different scans.
async function readHTML(request: Request, file: SourceItem, index: number, signal: AbortSignal) {
  if (!webDocument(file) && !templateFile(file)) throw Error('TEMPLATE');
  if (file.size !== undefined && file.size > previewBytes) throw Error('BUDGET');
  const expected = { file: file.file, digest: file.digest, index };
  const lines: string[] = [];
  const encoder = new TextEncoder();
  let bytes = 0;
  let total: number | undefined;
  for (let count = 0; count < 10; count++) {
    const after = lines.length;
    const page = await request<SourcePage>({ action: 'source', ...expected, after }, signal);
    if (!matchesSource(expected, after, after + 1, page) || (total !== undefined && page.total !== total))
      throw Error('CONFLICT');
    total = page.total;
    bytes += encoder.encode(page.items.join('\n')).length + (after ? 1 : 0);
    if (total > previewLines || bytes > previewBytes) throw Error('BUDGET');
    lines.push(...page.items);
    if (page.next === null) {
      const text = lines.join('\n');
      return webDocument(file) ? text : staticTemplate(text);
    }
  }
  throw Error('BUDGET');
}

const tags = new Set(
  (
    'a abbr address article aside b blockquote br button caption cite code dd del details div dl dt em ' +
    'figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i ins kbd li main mark nav ol p pre q s ' +
    'section small span strong sub summary sup table tbody td tfoot th thead time tr u ul'
  ).split(' '),
);

// A blank frame lets the parent build a document without granting scripts,
// forms, navigation or network access. Never attach a parsed source node.
// Copy only presentation elements, text and a small set of layout attributes.
function renderPage(frame: HTMLIFrameElement, html: string) {
  const doc = frame.contentDocument;
  const win = frame.contentWindow as (Window & typeof globalThis) | null;
  if (!doc || !win) throw Error('UNAVAILABLE');
  const policy = doc.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = "default-src 'none'; base-uri 'none'; form-action 'none'";
  doc.head.replaceChildren(policy);
  const inert = document.implementation.createHTMLDocument('');
  inert.documentElement.innerHTML = html;
  const sheet = new win.CSSStyleSheet();
  // Constructed sheets ignore @import. The frame policy also blocks CSS URLs.
  sheet.replaceSync(Array.from(inert.querySelectorAll('style'), (node) => node.textContent).join('\n'));
  doc.adoptedStyleSheets = [sheet];
  function copy(source: HTMLElement, target: HTMLElement) {
    for (const key of ['class', 'id', 'dir', 'lang', 'colspan', 'rowspan', 'open']) {
      const value = source.getAttribute(key);
      if (value !== null) target.setAttribute(key, value);
    }
    target.style.cssText = source.getAttribute('style') ?? '';
    for (const node of source.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) target.append(node.textContent ?? '');
      else if (node instanceof HTMLElement && tags.has(node.localName)) {
        const child = target.ownerDocument.createElement(node.localName);
        copy(node, child);
        target.append(child);
      } else if (node instanceof HTMLImageElement && node.alt) target.append(node.alt);
    }
  }
  const body = doc.createElement('body');
  copy(inert.body, body);
  doc.body.replaceWith(body);
}

export function WebPreview({
  actions,
  file,
  index,
  tools,
  back,
  code,
}: {
  actions: ReactNode;
  file: SourceItem;
  index: number;
  tools: Tools;
  back: () => void;
  code: () => void;
}) {
  const { request, lang: en } = tools;
  const frame = useRef<HTMLIFrameElement>(null);
  const returnButton = useRef<HTMLButtonElement>(null);
  const [html, show] = useState<string>();
  const [failure, fail] = useState<unknown>();
  useLayoutEffect(() => {
    if (document.activeElement === document.body) returnButton.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    fail(undefined);
    show(undefined);
    void readHTML(request, file, index, signal)
      .then((result) => {
        if (!signal.aborted) show(result);
      })
      .catch((error) => {
        if (!signal.aborted) fail(error);
      });
    return () => controller.abort();
  }, [request, index, file]);
  useLayoutEffect(() => {
    if (!frame.current || html === undefined) return;
    try {
      renderPage(frame.current, html);
    } catch (error) {
      fail(error);
    }
  }, [html]);
  return (
    <section className="web-preview">
      <header>
        <button
          type="button"
          ref={returnButton}
          aria-label={en ? 'Back to files' : '返回文件列表'}
          onClick={back}
        >
          ←
        </button>
        <span title={file.file}>{file.file}</span>
        <button type="button" onClick={code}>
          <Icon name="code" size={14} />
          {en ? 'Source' : '查看源码'}
        </button>
        {actions}
      </header>
      <small>
        {templateFile(file)
          ? en
            ? 'Static HTML template · No code runs'
            : 'HTML 模板预览 · 未运行项目代码'
          : en
            ? 'Static preview · Scripts and external resources disabled'
            : '静态预览 · 脚本与外部资源已禁用'}
      </small>
      {failure !== undefined ? (
        <p className="warning" role="alert">
          {failure instanceof Error && failure.message === 'BUDGET'
            ? en
              ? 'Preview limit is 256 KiB and 2,000 lines. Open the source to read it.'
              : '预览上限为 256 KiB、2000 行，请查看源码。'
            : failure instanceof Error && failure.message === 'TEMPLATE'
              ? en
                ? 'No complete static HTML template found. Dynamic expressions require running the project.'
                : '未找到完整的静态 HTML 模板。含动态表达式的页面需要运行项目才能查看。'
              : describe(failure, en)}
        </p>
      ) : html === undefined ? (
        <p role="status">{en ? 'Loading…' : '正在读取网页…'}</p>
      ) : (
        <iframe
          ref={frame}
          sandbox="allow-same-origin"
          referrerPolicy="no-referrer"
          title={en ? 'Static page preview' : '静态网页预览'}
        />
      )}
    </section>
  );
}
