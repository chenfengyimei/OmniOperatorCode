import type { ReplyFile } from '@omnioperator/wb-contracts';
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Run, SourceItem, Tools } from './channel.js';
import { Icon, Modal } from './ui.js';
import { webDocument } from './web-preview.js';

export type OpenReplyFile = (page: 'files' | 'web', index: number, item: SourceItem) => void;
type Scope = {
  tools: Tools;
  index: number;
  open: OpenReplyFile;
  active: boolean;
  supported: boolean;
};
export const ReplyResources = createContext<Scope | null>(null);

const imagePath = /\.(?:png|jpe?g|webp)$/i;
const unsafe = /[\p{Cc}\p{Cf}\p{Cs}\\<>"]/u;
function relativePath(raw: string) {
  try {
    const name = decodeURIComponent(raw.replace(/^\.\//, ''));
    if (
      !name ||
      name.length > 512 ||
      unsafe.test(name) ||
      /[:?#|*]/.test(name) ||
      name.split('/').some((part) => !part || part.startsWith('.') || /[. ]$/.test(part))
    )
      return;
    return name;
  } catch {
    return;
  }
}

// No image, prefetch, HTML or custom protocol in the answer. The real
// destination remains visible even when the model supplies a friendly label.
export function ReplyLink({
  raw,
  target,
  image,
  children,
}: {
  raw: string;
  target: string;
  image: boolean;
  children?: ReactNode;
}) {
  if (unsafe.test(target) || target.length > 4096) return raw;
  if (!/^https?:\/\//i.test(target)) {
    const file = relativePath(target);
    if (!file || (image && !imagePath.test(file))) return raw;
    return <FileLink file={file}>{children || file}</FileLink>;
  }
  let url: URL;
  try {
    if (/\s/.test(target) || /^https?:\/\/[/?#]/i.test(target)) return raw;
    url = new URL(target);
    if (url.username || url.password || !url.hostname || unsafe.test(decodeURI(target))) return raw;
  } catch {
    return raw;
  }
  const picture = image || /\.(?:png|jpe?g|webp|gif|avif|svg|bmp)$/i.test(url.pathname);
  return (
    <a
      className="reply-link"
      href={url.href}
      rel="noopener noreferrer"
      target="_blank"
      referrerPolicy="no-referrer"
      title={url.href}
    >
      {picture && <Icon name="image" size={15} />}
      <bdi>{children || target}</bdi>
      {children && <small aria-hidden="true">{url.host}</small>}
      {!picture && <Icon name="external" size={13} />}
    </a>
  );
}

const partBytes = 128 * 1024;
async function readFile(scope: Scope, file: string, signal: AbortSignal) {
  const {
    tools: { request, project, generation },
    index,
  } = scope;
  let first: ReplyFile | undefined;
  let bytes: Uint8Array<ArrayBuffer> | undefined;
  for (let part = 0; part < 32; part++) {
    signal.throwIfAborted();
    const row = await request<ReplyFile>({ action: 'replyFile', index, file, part }, signal);
    signal.throwIfAborted();
    if (
      row.project !== project.id ||
      row.trust !== project.trust ||
      row.generation !== generation ||
      row.index !== index ||
      row.file !== file ||
      row.part !== part ||
      !/^[a-f0-9]{64}$/.test(row.digest) ||
      !Number.isSafeInteger(row.size) ||
      row.size < 0 ||
      (first &&
        (row.digest !== first.digest || row.size !== first.size || row.image?.type !== first.image?.type))
    )
      throw Error('CONFLICT');
    if (!imagePath.test(file)) {
      if (row.image !== null || part) throw Error('CONFLICT');
      return { file, digest: row.digest, size: row.size };
    }
    if (
      !row.image ||
      !['image/png', 'image/jpeg', 'image/webp'].includes(row.image.type) ||
      row.size < 1 ||
      row.size > 32 * partBytes ||
      row.image.data.length > 174764
    )
      throw Error('CONFLICT');
    first ??= row;
    bytes ??= new Uint8Array(row.size);
    const offset = part * partBytes;
    const block = atob(row.image.data);
    if (block.length !== Math.min(row.size - offset, partBytes)) throw Error('CONFLICT');
    for (let i = 0; i < block.length; i++) bytes[offset + i] = block.charCodeAt(i);
    if (offset + block.length !== row.size) continue;
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    if (Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('') !== row.digest)
      throw Error('CONFLICT');
    signal.throwIfAborted();
    const bitmap = await createImageBitmap(new Blob([bytes], { type: row.image.type }));
    if (
      signal.aborted ||
      bitmap.width > 8192 ||
      bitmap.height > 8192 ||
      bitmap.width * bitmap.height > 16777216
    ) {
      bitmap.close();
      throw Error('BUDGET');
    }
    return bitmap;
  }
  throw Error('BUDGET');
}

function ImagePreview({ bitmap, file, close }: { bitmap: ImageBitmap; file: string; close: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [zoom, setZoom] = useState(false);
  useLayoutEffect(() => {
    ref.current?.getContext('2d')?.drawImage(bitmap, 0, 0);
  }, [bitmap]);
  return (
    <Modal title={file} close={close}>
      <button
        className="reply-image"
        type="button"
        onClick={() => setZoom(!zoom)}
        aria-pressed={zoom}
        aria-label={file}
      >
        <canvas ref={ref} width={bitmap.width} height={bitmap.height} role="img" aria-label={file} />
      </button>
      <small>
        {bitmap.width} × {bitmap.height}
      </small>
    </Modal>
  );
}

function FileLink({ file, children }: { file: string; children: ReactNode }) {
  const scope = useContext(ReplyResources);
  if (!scope?.supported) return children;
  const key = JSON.stringify([
    scope.tools.project.id,
    scope.tools.project.trust,
    scope.tools.generation,
    scope.index,
    scope.active,
    file,
  ]);
  return (
    <ProjectLink key={key} file={file} scope={scope}>
      {children}
    </ProjectLink>
  );
}

function ProjectLink({ file, children, scope }: { file: string; children: ReactNode; scope: Scope }) {
  const controller = useRef<AbortController | null>(null);
  const [state, set] = useState<'loading' | 'missing' | 'large' | ImageBitmap>();
  const bitmap = typeof state === 'object' ? state : undefined;
  const { active } = scope;
  useLayoutEffect(
    () => () => {
      controller.current?.abort();
      controller.current = null;
    },
    [],
  );
  useEffect(() => () => bitmap?.close(), [bitmap]);
  const picture = imagePath.test(file);
  const web = /\.html?$/i.test(file);
  const en = scope.tools.lang;
  const open = async () => {
    if (!scope.active || controller.current) return;
    if (!scope.index) return set('missing');
    const pending = new AbortController();
    controller.current = pending;
    set('loading');
    try {
      const item = await readFile(scope, file, pending.signal);
      if (pending.signal.aborted) {
        if ('close' in item) item.close();
        return;
      }
      if ('close' in item) set(item);
      else {
        set(undefined);
        scope.open(webDocument(item) ? 'web' : 'files', scope.index, item);
      }
    } catch (error) {
      if (!pending.signal.aborted)
        set(error instanceof Error && error.message === 'BUDGET' ? 'large' : 'missing');
    } finally {
      if (controller.current === pending) controller.current = null;
    }
  };
  return (
    <>
      <button
        type="button"
        className="reply-link"
        title={file}
        onClick={open}
        aria-busy={state === 'loading'}
        disabled={!active || state === 'loading'}
      >
        <Icon name={picture ? 'image' : web ? 'globe' : 'page'} size={15} />
        <bdi>{children}</bdi>
      </button>
      {state === 'missing' && (
        <small role="status">
          {en ? ' File unavailable in this project.' : ' 当前项目中无法打开此文件。'}
        </small>
      )}
      {state === 'large' && (
        <small role="status">{en ? ' Image too large to preview.' : ' 图片超过预览上限。'}</small>
      )}
      {bitmap && active && <ImagePreview bitmap={bitmap} file={file} close={() => set(undefined)} />}
    </>
  );
}

export function ReplyPage({ page }: { page: NonNullable<Run['webPage']> }) {
  const scope = useContext(ReplyResources);
  if (!scope?.supported || !webDocument(page) || page.index !== scope.index) return null;
  const en = scope.tools.lang;
  return (
    <button
      type="button"
      className="reply-page"
      disabled={!scope.active}
      onClick={() => scope.open('web', page.index, page)}
      title={page.file}
    >
      <span className="reply-site">
        <Icon name="globe" size={21} />
      </span>
      <span>
        <strong>{en ? 'Web preview' : '网页预览'}</strong>
        <bdi>{page.file}</bdi>
      </span>
      <span>
        {en ? 'Open' : '打开'}
        <Icon name="arrow" size={14} />
      </span>
    </button>
  );
}
