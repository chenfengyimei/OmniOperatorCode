import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Patch } from './change-code.js';
import { visible } from './change-lines.js';
import { format, Icon } from './ui.js';

export function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="change-counts" dir="ltr">
      <span>+{format(added)}</span>
      <span>−{format(removed)}</span>
    </span>
  );
}

export function FileIcon({ file }: { file: string }) {
  const ext = file.split('.').at(-1)?.toLowerCase();
  if (ext === 'tsx' || ext === 'jsx')
    return (
      <svg
        aria-hidden="true"
        className="react-symbol"
        viewBox="0 0 20 20"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.15"
      >
        <circle cx="10" cy="10" r="1.2" fill="currentColor" />
        {[0, 60, 120].map((angle) => (
          <ellipse key={angle} cx="10" cy="10" rx="9" ry="3.55" transform={'rotate(' + angle + ' 10 10)'} />
        ))}
      </svg>
    );
  if (
    ext &&
    ['ts', 'js', 'md', 'css', 'scss', 'json', 'html', 'py', 'go', 'rs', 'yml', 'yaml', 'vue'].includes(ext)
  )
    return (
      <span className={'file-kind kind-' + ext} aria-hidden="true">
        {ext === 'json'
          ? '{}'
          : ext === 'html'
            ? '</>'
            : ext === 'scss' || ext === 'css'
              ? '#'
              : ext.slice(0, 2).toUpperCase()}
      </span>
    );
  return <Icon name="page" size={15} />;
}
type Folder = { folders: Map<string, Folder>; files: Patch[] };
function tree(files: Patch[]) {
  const root: Folder = { folders: new Map(), files: [] };
  for (const change of files) {
    const parts = change.file.split('/');
    let level = root;
    for (const name of parts.slice(0, -1)) {
      const sub: Folder = level.folders.get(name) ?? { folders: new Map(), files: [] };
      level.folders.set(name, sub);
      level = sub;
    }
    level.files.push(change);
  }
  return root;
}

export function FileTree({
  files,
  en,
  create,
  current,
  pick,
  reviewed,
  query,
  search,
}: {
  files: Patch[];
  en: boolean;
  create: string | undefined;
  current: string | undefined;
  pick: (file: string) => void;
  reviewed: Set<string>;
  query: string;
  search: (value: string) => void;
}) {
  const root = useMemo(() => tree(files), [files]);
  const [folded, fold] = useState(new Set<string>());
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!current || !el) return;
    const selected = el.querySelector<HTMLElement>('[aria-current=location]');
    if (!selected) return;
    const frame = el.getBoundingClientRect(),
      box = selected.getBoundingClientRect();
    if (box.top < frame.top) el.scrollTop += box.top - frame.top;
    else if (box.bottom > frame.bottom) el.scrollTop += box.bottom - frame.bottom;
  }, [current]);
  function folder(name: string, path: string, level: Folder, depth: number) {
    const open = !folded.has(path);
    return (
      <div key={path} className={depth ? 'diff-dir' : 'diff-root'}>
        <button
          className="diff-directory"
          type="button"
          aria-expanded={open}
          onClick={() => {
            const next = new Set(folded);
            if (open) next.add(path);
            else next.delete(path);
            fold(next);
          }}
        >
          <Icon name={open ? 'down' : 'arrow'} size={13} />
          {!!depth && <Icon name="folder" size={14} />}
          <bdi dir="ltr">{visible(name, false)}</bdi>
        </button>
        {open && (
          <div className={depth < 5 ? 'dir-inner' : undefined}>
            {[...level.folders].map(([key, child]) => folder(key, path + key + '/', child, depth + 1))}
            {level.files.map(({ file, hunk }) => {
              const added = file === create;
              const status = reviewed.has(file)
                ? en
                  ? 'Reviewed'
                  : '已审查'
                : added
                  ? en
                    ? 'New file'
                    : '新增文件'
                  : en
                    ? 'Modified'
                    : '已修改';
              return (
                <button
                  type="button"
                  className="tree-leaf"
                  key={file}
                  aria-current={file === current ? 'location' : undefined}
                  aria-label={visible(file, false) + ' · ' + status}
                  title={visible(file, false) + ' · ' + status}
                  onClick={() => pick(file)}
                >
                  <FileIcon file={file} />
                  <bdi dir="ltr">{visible(file.slice(file.lastIndexOf('/') + 1), false)}</bdi>
                  {hunk && <Counts {...hunk.counts} />}
                  <span aria-hidden="true" className={'tree-state' + (added ? ' created' : '')}>
                    {reviewed.has(file) ? <Icon name="tick" size={13} /> : added ? '+' : '•'}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }
  return (
    <aside className="diff-tree" aria-label={en ? 'Files' : '文件树'}>
      <label>
        <Icon name="search" size={15} />
        <input
          type="search"
          autoComplete="off"
          aria-label={en ? 'Filter changed files' : '筛选文件'}
          placeholder={en ? 'Filter files...' : '筛选文件...'}
          value={query}
          onChange={(e) => {
            fold(new Set());
            search(e.target.value);
          }}
        />
      </label>
      <div className="tree-scroll" ref={scroller}>
        {folder(en ? 'Changed files' : '已更改的文件', '', root, 0)}
      </div>
    </aside>
  );
}
