import { type ReactNode, type RefObject, useLayoutEffect, useRef } from 'react';

export type SessionMenuState = {
  trigger: RefObject<HTMLButtonElement | null>;
  open: boolean;
  toggle: (open: boolean) => void;
};

// Keep the menu near its trigger, even in a scrolled rail or a short window.
export function SessionMenu({
  trigger,
  toggle,
  en,
  children,
  id = 'session-actions',
  label,
}: Pick<SessionMenuState, 'trigger' | 'toggle'> & {
  en: boolean;
  children: ReactNode;
  id?: string;
  label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current;
    const button = trigger.current;
    if (!menu || !button) return;
    const place = () => {
      const bounds = button.getBoundingClientRect();
      const height = menu.offsetHeight;
      if (!bounds.width || bounds.bottom < 0 || bounds.top > innerHeight) return toggle(false);
      const below = bounds.bottom + 4;
      const top =
        below + height > innerHeight - 8 && bounds.top >= height + 12 ? bounds.top - height - 4 : below;
      menu.style.top = Math.max(8, Math.min(top, innerHeight - height - 8)) + 'px';
      menu.style.left = Math.max(8, Math.min(bounds.left, innerWidth - menu.offsetWidth - 8)) + 'px';
    };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !menu.contains(event.target) && !button.contains(event.target))
        toggle(false);
    };
    const observer = new ResizeObserver(place);
    observer.observe(button.parentElement ?? button);
    observer.observe(menu);
    place();
    (menu.querySelector<HTMLButtonElement>('button:enabled') ?? menu).focus({ preventScroll: true });
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
    };
  }, [trigger, toggle]);
  return (
    <div
      role="menu"
      id={id}
      className="session-actions"
      aria-label={label ?? (en ? 'Conversation actions' : '会话操作')}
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
