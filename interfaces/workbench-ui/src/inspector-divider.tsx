import {
  createContext,
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { type GroupTabs, InspectorHeader, type Tabs, tabLabel } from './inspector-tabs.js';
import { type Cut, type Exact, paneLayout, stripHeight } from './pane-layout.js';

function usePaneFrames(workspace: Tabs, visible: boolean) {
  const frame = useRef<HTMLDivElement>(null);
  const [size, measure] = useState({ width: 0, height: 0 });
  const [exact, remember] = useState<Exact>();
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el || !visible) return;
    let width = el.clientWidth;
    let height = el.clientHeight;
    measure((last) => (last.width === width && last.height === height ? last : { width, height }));
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width: w, height: h } = entry.contentRect;
      if (!w || !h || (width === w && height === h)) return;
      width = w;
      height = h;
      // Only frame consumers update. Editors, menus and gateway subscriptions
      // stay still while the native window is being resized.
      measure({ width, height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible]);
  const { desk, groups } = workspace;
  const primary = groups.find((g) => g.tabs.some((t) => !t.id));
  const inspecting = groups.find((g) => !g.tabs.some((t) => !t.id)) ?? groups[0];
  const review = ['changes', 'results'].includes(workspace.current?.path[workspace.current.at]?.page ?? '');
  const layout = useMemo(() => paneLayout(desk, size, review, exact), [desk, size, review, exact]);
  function resize(cut: Cut, to?: number, preview = false) {
    const space = cut.vertical ? cut.box.width : cut.box.height;
    const px = Math.max(cut.min, Math.min(cut.max, Math.round(to ?? space / 2)));
    const ratio = Math.max(15, Math.min(85, Math.round((px / space) * 100)));
    remember(
      to === undefined
        ? undefined
        : {
            id: cut.split.id,
            vertical: cut.vertical,
            space,
            size: px,
            ratio,
            preview,
          },
    );
    if (!preview) workspace.resizeSplit(cut.split.id, ratio, to === undefined);
  }
  const main = primary && layout.frames.get(primary.id);
  const showMain = !visible || !!(main && !primary?.current?.id);
  const mainStyle =
    visible && main
      ? { ...main, top: main.top + stripHeight, height: Math.max(0, main.height - stripHeight) }
      : undefined;
  return { frame, mainStyle, showMain, primary, inspecting, ...layout, resize };
}
type Frames = ReturnType<typeof usePaneFrames>;
const Geometry = createContext<Frames | null>(null);
function useGeometry() {
  const value = useContext(Geometry);
  if (!value) throw Error('Missing workspace frame');
  return value;
}

function PaneSelector({ workspace, en, blocked }: { workspace: Tabs; en: boolean; blocked: boolean }) {
  const strip = useRef<HTMLDivElement>(null);
  const activeGroup = workspace.activeGroup;
  useLayoutEffect(() => {
    strip.current
      ?.querySelector(`[data-pane="${activeGroup}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeGroup]);
  return (
    <nav className="pane-selector" ref={strip} aria-label={en ? 'Switch panes' : '切换分屏'} inert={blocked}>
      {workspace.groups.map((g) => {
        const label = g.current ? tabLabel(g.current, en) : g.id;
        return (
          <button
            type="button"
            key={g.id}
            title={label}
            data-pane={g.id}
            aria-pressed={g.id === workspace.activeGroup}
            onClick={() => workspace.focusGroup(g.id)}
          >
            {label}
          </button>
        );
      })}
    </nav>
  );
}

export function WorkspaceFrame({
  workspace,
  visible,
  blocked,
  en,
  children,
}: {
  workspace: Tabs;
  visible: boolean;
  blocked: boolean;
  en: boolean;
  children: ReactNode;
}) {
  const frames = usePaneFrames(workspace, visible);
  return (
    <Geometry.Provider value={frames}>
      <div className="workspace-frame" ref={frames.frame}>
        {visible && frames.compact && <PaneSelector workspace={workspace} en={en} blocked={blocked} />}
        {children}
      </div>
    </Geometry.Provider>
  );
}

export function MainPane({
  children,
  blocked,
  synced,
  workspace,
}: {
  children: ReactNode;
  blocked: boolean;
  synced: number;
  workspace: Tabs;
}) {
  const frames = useGeometry();
  return (
    <main
      hidden={!frames.showMain}
      style={frames.mainStyle}
      inert={blocked}
      data-events-through={synced}
      onFocusCapture={(e) => {
        if (frames.mainStyle && frames.primary && e.target.matches('textarea,input'))
          workspace.focusGroup(frames.primary.id);
      }}
    >
      {children}
    </main>
  );
}
const StableHeader = memo(InspectorHeader);

function InspectorDivider({ cut, resize, en }: { cut: Cut; resize: Frames['resize']; en: boolean }) {
  const drag = useRef<
    { id: number; start: number; size: number; next?: number; frame?: number | undefined } | undefined
  >(undefined);
  function cancel() {
    if (drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame);
    drag.current = undefined;
  }
  useLayoutEffect(
    () => () => {
      if (drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame);
      drag.current = undefined;
    },
    [],
  );
  const { box, first, vertical, size, min, max } = cut;
  const label = first
    ? en
      ? 'Resize side panel'
      : '调整侧栏大小'
    : en
      ? 'Resize split pane'
      : '调整分屏比例';
  return (
    <hr
      className="inspector-divider"
      tabIndex={0}
      style={
        vertical
          ? { left: box.left + size - 4, top: box.top, width: 8, height: box.height }
          : { left: box.left, top: box.top + size - 4, width: box.width, height: 8 }
      }
      aria-label={label}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      title={en ? 'Drag to resize · Double-click to reset' : '拖动调整大小，双击恢复默认'}
      onDoubleClick={() => resize(cut)}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, start: vertical ? event.clientX : event.clientY, size };
      }}
      onPointerMove={(event) => {
        const from = drag.current;
        if (!from || from.id !== event.pointerId) return;
        from.next = from.size + (vertical ? event.clientX : event.clientY) - from.start;
        if (from.frame !== undefined) return;
        from.frame = requestAnimationFrame(() => {
          from.frame = undefined;
          if (drag.current === from) resize(cut, from.next, true);
        });
      }}
      onPointerUp={(event) => {
        const from = drag.current;
        if (!from || from.id !== event.pointerId) return;
        cancel();
        if (from.next !== undefined)
          resize(cut, from.size + (vertical ? event.clientX : event.clientY) - from.start);
      }}
      onLostPointerCapture={() => {
        const from = drag.current;
        cancel();
        if (from?.next !== undefined) resize(cut, from.size, true);
      }}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 64 : 24;
        if (event.key === (vertical ? 'ArrowLeft' : 'ArrowUp')) resize(cut, size - step);
        else if (event.key === (vertical ? 'ArrowRight' : 'ArrowDown')) resize(cut, size + step);
        else if (event.key === 'Home') resize(cut, min);
        else if (event.key === 'End') resize(cut, max);
        else return;
        event.preventDefault();
      }}
    />
  );
}

// Keep the React subtree and its in-flight requests alive across reparenting.
function TabSlot({ target, active, children }: { target: string; active: boolean; children: ReactNode }) {
  const [host] = useState(() => document.createElement('div'));
  useLayoutEffect(() => {
    const panel = document.getElementById(target);
    panel?.appendChild(host);
    return () => host.remove();
  }, [host, target]);
  useLayoutEffect(() => {
    host.hidden = !active;
    host.className = 'pane-slot';
  }, [host, active]);
  return createPortal(children, host);
}

export function InspectorGroupLayout({
  workspace: w,
  en,
  visible,
  blocked,
  hide,
  closeInspector,
  render,
}: {
  workspace: Tabs;
  en: boolean;
  visible: boolean;
  blocked: boolean;
  hide: () => void;
  closeInspector: RefObject<HTMLButtonElement | null>;
  render: (g: GroupTabs, active: boolean) => ReactNode;
}) {
  const f = useGeometry();
  // Portal contents are physical descendants of the pane, not React children.
  const target = useCallback((g: GroupTabs) => `pane-content-${g.id}`, []);
  // Pixel-only changes do not invalidate the mounted tab contents.
  const single = f.compact ? w.activeGroup : w.desk.zoom;
  const slots = useMemo(
    () =>
      w.groups.flatMap((g) =>
        g.tabs.flatMap((tab) => {
          if (!tab.id) return [];
          const active = visible && (!single || single === g.id) && tab === g.current;
          return [
            <TabSlot key={tab.id} active={active} target={target(g)}>
              {render({ ...g, tabs: [tab], current: active ? tab : undefined }, active)}
            </TabSlot>,
          ];
        }),
      ),
    [w.groups, single, render, target, visible],
  );
  return (
    <>
      {w.groups.map((g) => {
        const box = f.frames.get(g.id);
        const main = g.current?.id === 0;
        const active = g.id === w.activeGroup;
        return (
          <aside
            key={g.id}
            hidden={!visible || !box}
            inert={blocked || !visible || !box}
            id={visible && g === f.inspecting ? 'inspector' : undefined}
            className={`inspector-group ${main ? 'primary-strip' : 'inspector'}`}
            data-active={active || undefined}
            aria-label={main ? (en ? 'Main tabs' : '主会话标签页') : en ? 'Inspector' : '会话侧栏'}
            ref={(el) => {
              if (!el) return;
              const focus = () => w.focusGroup(g.id);
              el.addEventListener('pointerdown', focus, true);
              el.addEventListener('focusin', focus, true);
              return () => {
                el.removeEventListener('pointerdown', focus, true);
                el.removeEventListener('focusin', focus, true);
              };
            }}
            style={main ? { ...box, height: stripHeight } : box}
          >
            {visible && (box || f.compact) && (
              <StableHeader
                group={g}
                workspace={w}
                en={en}
                hide={hide}
                closeInspector={active ? closeInspector : undefined}
              />
            )}
            <div id={target(g)} className="pane-content" hidden={main} />
          </aside>
        );
      })}
      {slots}
      {visible &&
        !blocked &&
        f.cuts.map((cut) => <InspectorDivider key={cut.split.id} cut={cut} resize={f.resize} en={en} />)}
      {w.full && (
        <div role="alert" className="workspace-limit">
          {en ? 'This pane is full. Move a tab or close one first.' : '面板已满，请移动或关闭一个标签。'}
          <button type="button" onClick={w.clearLimit}>
            {en ? 'Dismiss' : '知道了'}
          </button>
        </div>
      )}
    </>
  );
}
