import { type ReactNode, type RefObject, useLayoutEffect, useRef } from 'react';

export type SessionMenuState = {
  trigger: RefObject<HTMLButtonElement | null>;
  open: boolean;
  toggle: (open: boolean) => void;
};

// Anchor to the header, but keep the commands with their own conversation,
// draft revision and preview. Replacing the session dismisses the menu.
export function SessionMenu({
  trigger,
  toggle,
  en,
  children,
}: Pick<SessionMenuState, 'trigger' | 'toggle'> & { en: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current;
    const button = trigger.current;
    if (!menu || !button) return;
    const place = () => {
      const bounds = button.getBoundingClientRect();
      menu.style.top = bounds.bottom + 4 + 'px';
      menu.style.left = Math.max(8, Math.min(bounds.left, innerWidth - menu.offsetWidth - 8)) + 'px';
    };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !menu.contains(event.target) && !button.contains(event.target))
        toggle(false);
    };
    const observer = new ResizeObserver(place);
    observer.observe(button.parentElement ?? button);
    place();
    (menu.querySelector<HTMLButtonElement>('button:enabled') ?? menu).focus({ preventScroll: true });
    window.addEventListener('resize', place);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
    };
  }, [trigger, toggle]);
  return (
    <div
      role="menu"
      id="session-actions"
      aria-label={en ? 'Conversation actions' : '会话操作'}
      tabIndex={-1}
      ref={ref}
      onKeyDown={(e) => {
        if (e.key === 'Escape' || e.key === 'Tab') {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
          }
          toggle(false);
          trigger.current?.focus({ preventScroll: true });
          return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : (i + items.length + (e.key === 'ArrowUp' ? -1 : 1)) % items.length;
        items[next]?.focus();
      }}
    >
      {children}
    </div>
  );
}
