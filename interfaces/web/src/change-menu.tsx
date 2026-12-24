import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { Icon, type IconName } from './ui.js';

export function ToolButton({
  title,
  icon,
  click,
  pressed,
}: {
  title: string;
  icon: IconName;
  click: () => void;
  pressed?: boolean;
}) {
  return (
    <button type="button" title={title} aria-label={title} aria-pressed={pressed} onClick={click}>
      <Icon name={icon} size={16} />
    </button>
  );
}

export function ChangeMenu({
  label,
  trigger,
  children,
}: {
  label: string;
  trigger: ReactNode;
  children: ReactNode;
}) {
  const holder = useRef<HTMLFieldSetElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [open, set] = useState(false);
  useLayoutEffect(() => {
    const el = holder.current,
      panel = content.current,
      button = opener.current;
    const root = el?.closest('.review-files');
    if (!open || !el || !panel || !button || !root) return;
    const position = () => {
      const frame = root.getBoundingClientRect(),
        rect = button.getBoundingClientRect();
      panel.style.left =
        Math.max(frame.left + 5 - rect.left, Math.min(0, frame.right - rect.left - panel.offsetWidth - 5)) +
        'px';
      const below = frame.bottom - rect.bottom - 8;
      const above = rect.top - frame.top - 8;
      const up = below < Math.min(panel.scrollHeight, 190) && above > below;
      panel.style.maxHeight = Math.max(50, up ? above : below) + 'px';
      panel.classList.toggle('upward', up);
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(root);
    const outside = (e: Event) => {
      if (e.target instanceof Node && !el.contains(e.target)) set(false);
    };
    // React delegates button actions to the root. Dismiss after those actions,
    // so the control is still mounted when its handler receives the click.
    const choose = (e: MouseEvent) => {
      if (
        e.target instanceof Element &&
        panel.contains(e.target) &&
        e.target.closest('button:not([disabled])')
      ) {
        if (panel.contains(document.activeElement)) button.focus({ preventScroll: true });
        set(false);
      }
    };
    document.addEventListener('click', choose);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      observer.disconnect();
      document.removeEventListener('click', choose);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);
  return (
    <fieldset
      className="diff-menu"
      aria-label={label}
      ref={holder}
      onKeyDown={(e) => {
        if (!open) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          set(false);
          opener.current?.focus();
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const items = [
            ...(content.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? []),
          ].filter((b) => b.offsetWidth);
          const current = items.findIndex((item) => item === document.activeElement);
          e.preventDefault();
          items
            .at(
              current < 0 && e.key === 'ArrowUp'
                ? -1
                : (current + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length,
            )
            ?.focus();
        }
      }}
    >
      <button
        type="button"
        aria-label={label}
        title={label}
        ref={opener}
        aria-expanded={open}
        onClick={() => set(!open)}
      >
        {trigger}
      </button>
      {open && (
        <div className="diff-popup" ref={content}>
          {children}
        </div>
      )}
    </fieldset>
  );
}
