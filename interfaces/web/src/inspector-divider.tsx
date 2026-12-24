import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNarrow } from './focus.js';
import { type GroupTabs, InspectorHeader, type Tabs } from './inspector-tabs.js';
import type { Split } from './workspace-model.js';

type Box = { left: number; top: number; width: number; height: number };
type Cut = {
  box: Box;
  split: Split;
  vertical: boolean;
  size: number;
  min: number;
  max: number;
  first: boolean;
};

export function usePaneFrames(workspace: Tabs, visible: boolean) {
  const frame = useRef<HTMLDivElement>(null);
  const [size, measure] = useState({ width: 0, height: 0 });
  const narrow = useNarrow(719);
  const [exact, remember] = useState<{ id: string; size: number; space: number; ratio: number }>();
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el || !visible) return;
    const sync = () => measure({ width: el.clientWidth, height: el.clientHeight });
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible]);
  const { desk, groups } = workspace;
  const first = desk.splits[0];
  const primary = groups.find((g) => g.tabs.some((t) => !t.id));
  const inspecting = groups.find((g) => !g.tabs.some((t) => !t.id)) ?? groups[0];
  const single = desk.zoom;
  const vertical = (s: Split) => s.axis === 'vertical' && !(narrow && s === first);
  // Measure bottom up so no deeply nested pane or its controls can be clipped.
  const minimum = new Map(
    groups.map((g) => {
      const page = g.current?.path[g.current.at]?.page;
      // Stacked panes can scroll together. Keep both the comment editor and
      // the lines it refers to visible, even with two Worker groups open.
      const height = !narrow ? 216 : page === 'changes' || page === 'results' ? 468 : 328;
      return [g.id, { width: Math.min(size.width, 286), height: Math.min(size.height, height) }];
    }),
  );
  const needs = new Map<string, { min: number; after: number }>();
  if (!single)
    for (const s of [...desk.splits].reverse()) {
      const a = minimum.get(s.parent),
        b = minimum.get(s.id);
      if (!a || !b) continue;
      const x = vertical(s);
      const min = x ? Math.max(a.width, s === first ? 390 : 0) : a.height;
      const after = x ? Math.max(b.width, s === first ? 310 : 0) : b.height;
      needs.set(s.id, { min, after });
      minimum.set(s.parent, {
        width: x ? min + after : Math.max(a.width, b.width),
        height: x ? Math.max(a.height, b.height) : min + after,
      });
    }
  const need = minimum.get(desk.root);
  const canvas = {
    width: Math.max(need?.width ?? 0, size.width),
    height: Math.max(need?.height ?? 0, size.height),
  };
  const frames = new Map<string, Box>([[single || desk.root, { ...canvas, left: 0, top: 0 }]]);
  const cuts: Cut[] = [];
  if (!single)
    for (const s of desk.splits) {
      const box = frames.get(s.parent),
        required = needs.get(s.id);
      if (!box || !required) continue;
      const x = vertical(s),
        space = x ? box.width : box.height;
      const min = required.min,
        max = space - required.after;
      const review = ['changes', 'results'].includes(
        workspace.current?.path[workspace.current.at]?.page ?? '',
      );
      const auto = review && x ? Math.round(space * 0.55) : Math.min(560, Math.round(space * 0.43));
      const preferred =
        desk.automatic && s === first
          ? space - auto
          : exact?.id === s.id && exact.space === space && exact.ratio === s.ratio
            ? exact.size
            : Math.round((space * s.ratio) / 100);
      const length = Math.max(min, Math.min(max, preferred));
      frames.set(s.parent, x ? { ...box, width: length } : { ...box, height: length });
      frames.set(
        s.id,
        x
          ? { ...box, left: box.left + length, width: space - length }
          : { ...box, top: box.top + length, height: space - length },
      );
      cuts.push({ box, split: s, vertical: x, size: length, min, max, first: s === first });
    }
  function resize(cut: Cut, to?: number) {
    const space = cut.vertical ? cut.box.width : cut.box.height;
    const px = Math.max(cut.min, Math.min(cut.max, Math.round(to ?? space / 2)));
    const ratio = Math.round((px / space) * 100);
    remember(to === undefined ? undefined : { id: cut.split.id, space, size: px, ratio });
    workspace.resizeSplit(cut.split.id, ratio, to === undefined);
  }
  const main = primary && frames.get(primary.id);
  const showMain = !visible || !!(main && !primary?.current?.id);
  const mainStyle =
    visible && main ? { ...main, top: main.top + 42, height: Math.max(0, main.height - 42) } : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reveal the active pane on group, orientation and zoom changes only.
  useLayoutEffect(() => {
    if (!visible) return;
    const el = frame.current?.querySelector<HTMLElement>('[data-active=true].inspector-group');
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [visible, workspace.activeGroup, single, narrow]);
  return { frame, mainStyle, showMain, primary, inspecting, frames, cuts, resize };
}
type Frames = ReturnType<typeof usePaneFrames>;

function InspectorDivider({ cut, resize, en }: { cut: Cut; resize: Frames['resize']; en: boolean }) {
  const drag = useRef<{ id: number; start: number; size: number } | undefined>(undefined);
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
        if (from?.id === event.pointerId)
          resize(cut, from.size + (vertical ? event.clientX : event.clientY) - from.start);
      }}
      onLostPointerCapture={() => {
        drag.current = undefined;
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
  frames: f,
  en,
  visible,
  blocked,
  hide,
  closeInspector,
  render,
}: {
  workspace: Tabs;
  frames: Frames;
  en: boolean;
  visible: boolean;
  blocked: boolean;
  hide: () => void;
  closeInspector: RefObject<HTMLButtonElement | null>;
  render: (g: GroupTabs, active: boolean) => ReactNode;
}) {
  const target = (g: GroupTabs) => 'pane-content-' + g.id;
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
            className={'inspector-group ' + (main ? 'primary-strip' : 'inspector')}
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
            style={main ? { ...box, height: 42 } : box}
          >
            {visible && box && (
              <InspectorHeader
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
      {w.groups.flatMap((g) =>
        g.tabs.flatMap((tab) => {
          if (!tab.id) return [];
          const active = visible && f.frames.has(g.id) && tab === g.current;
          return [
            <TabSlot key={tab.id} active={active} target={target(g)}>
              {render({ ...g, tabs: [tab], current: active ? tab : undefined }, active)}
            </TabSlot>,
          ];
        }),
      )}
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
