import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { useNarrow } from './focus.js';

export function InspectorDivider({
  panel,
  visible,
  disabled,
  en,
  reviewing,
}: {
  reviewing: boolean;
  panel: RefObject<HTMLElement | null>;
  visible: boolean;
  disabled: boolean;
  en: boolean;
}) {
  const stacked = useNarrow(719);
  const axis = stacked ? 'height' : 'width';
  const [preferred, setPreferred] = useState<{ width?: number; height?: number }>({});
  const [room, measure] = useState(0);
  const drag = useRef<{ id: number; start: number; size: number } | undefined>(undefined);
  const min = stacked ? Math.min(180, Math.floor(room * 0.4)) : 310;
  const max = Math.max(min, Math.min(Math.floor(room * 0.66), room - (stacked ? 246 : 390)));
  const initial = reviewing && !stacked ? Math.round(room * 0.55) : Math.min(560, Math.round(room * 0.43));
  const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value)));
  const size = clamp(preferred[axis] ?? initial);
  function resize(value: number) {
    setPreferred((previous) => ({ ...previous, [axis]: clamp(value) }));
  }

  useLayoutEffect(() => {
    const shell = panel.current?.parentElement;
    const main = shell?.querySelector('main');
    const rail = shell?.querySelector('.rail');
    if (!visible || !shell || !main) return;
    const sync = () =>
      measure(
        stacked
          ? shell.clientHeight
          : shell.getBoundingClientRect().right - main.getBoundingClientRect().left,
      );
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(shell);
    if (rail) observer.observe(rail);
    return () => {
      observer.disconnect();
      drag.current = undefined;
    };
  }, [panel, visible, stacked]);
  useLayoutEffect(() => {
    if (visible && panel.current) panel.current.style.flexBasis = size + 'px';
  }, [panel, size, visible]);

  if (!visible) return null;
  const label = en ? 'Resize side panel' : '调整侧栏大小';
  return (
    <hr
      className="inspector-divider"
      tabIndex={0}
      inert={disabled}
      aria-controls="inspector"
      aria-label={label}
      aria-orientation={stacked ? 'horizontal' : 'vertical'}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      title={en ? 'Drag to resize · Double-click to reset' : '拖动调整大小，双击恢复默认'}
      onDoubleClick={() => setPreferred(({ [axis]: _, ...rest }) => rest)}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, start: stacked ? event.clientY : event.clientX, size };
      }}
      onPointerMove={(event) => {
        const from = drag.current;
        if (from?.id === event.pointerId)
          resize(from.size + from.start - (stacked ? event.clientY : event.clientX));
      }}
      onLostPointerCapture={() => {
        drag.current = undefined;
      }}
      onKeyDown={(event) => {
        if (event.key === (stacked ? 'ArrowUp' : 'ArrowLeft')) resize(size + 24);
        else if (event.key === (stacked ? 'ArrowDown' : 'ArrowRight')) resize(size - 24);
        else if (event.key === 'Home') resize(min);
        else if (event.key === 'End') resize(max);
        else return;
        event.preventDefault();
      }}
    />
  );
}
