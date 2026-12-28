import { useId, useLayoutEffect, useRef, useState } from 'react';

export type ComposerMenus = ReturnType<typeof useComposerMenus>;

export function useComposerMenus() {
  const [modelOpen, setModelOpen] = useState<'model' | 'effort'>();
  const pickerId = useId();
  const effortButton = useRef<HTMLButtonElement>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [permissionOpen, setPermissionOpen] = useState(false);
  const permissionButton = useRef<HTMLButtonElement>(null);
  const permissionMenu = useRef<HTMLDivElement>(null);
  const modelButton = useRef<HTMLButtonElement>(null);
  const contextButton = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const contextMenu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!modelOpen && !contextOpen && !permissionOpen) return;
    const trigger =
      modelOpen === 'effort'
        ? effortButton.current
        : modelOpen
          ? modelButton.current
          : permissionOpen
            ? permissionButton.current
            : contextButton.current;
    const menu = modelOpen ? picker.current : permissionOpen ? permissionMenu.current : contextMenu.current;
    if (!trigger || !menu) return;
    function dismiss() {
      setModelOpen(undefined);
      setContextOpen(false);
      setPermissionOpen(false);
    }
    const place = () => {
      const rect = trigger.getBoundingClientRect();
      const w = document.documentElement.clientWidth;
      menu.style.left =
        Math.max(
          8,
          Math.min(w - menu.offsetWidth - 8, modelOpen ? rect.right - menu.offsetWidth : rect.left),
        ) + 'px';
      if (rect.top > innerHeight - rect.bottom) {
        menu.style.bottom = innerHeight - rect.top + 6 + 'px';
        menu.style.top = 'auto';
        menu.style.maxHeight = Math.max(56, rect.top - 14) + 'px';
      } else {
        menu.style.top = rect.bottom + 6 + 'px';
        menu.style.bottom = 'auto';
        menu.style.maxHeight = Math.max(56, innerHeight - rect.bottom - 14) + 'px';
      }
    };
    place();
    const search = menu.querySelector<HTMLInputElement>('input[type=search]');
    const buttons = () =>
      Array.from(
        menu.querySelectorAll<HTMLButtonElement>(search ? '[role=menuitemradio]:enabled' : 'button:enabled'),
      );
    const initial = menu.querySelector<HTMLButtonElement>('[aria-checked=true]:enabled') ?? buttons()[0];
    (search ?? initial)?.focus({ preventScroll: true });
    initial?.scrollIntoView({ block: 'nearest' });
    const close = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
        trigger.focus({ preventScroll: true });
      } else if (modelOpen === 'effort' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const levels = buttons().filter((button) => button.hasAttribute('data-effort'));
        const n = levels.indexOf(document.activeElement as HTMLButtonElement);
        if (n < 0) return;
        e.preventDefault();
        levels[(n + (e.key === 'ArrowLeft' ? -1 : 1) + levels.length) % levels.length]?.focus();
      } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
        if (search && e.target === search && (e.key === 'Home' || e.key === 'End')) return;
        e.preventDefault();
        const items = buttons();
        if (search && e.target === search) {
          (e.key === 'ArrowDown' ? items[0] : items.at(-1))?.focus();
          return;
        }
        const n = items.indexOf(document.activeElement as HTMLButtonElement);
        const target =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : (n + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
        items[target]?.focus();
      }
    };
    const outside = (e: Event) => {
      if (e.target instanceof Node && !menu.contains(e.target) && !trigger.contains(e.target)) dismiss();
    };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    window.addEventListener('keydown', close, true);
    window.addEventListener('pointerdown', outside);
    window.addEventListener('focusin', outside);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('keydown', close, true);
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('focusin', outside);
    };
  }, [modelOpen, contextOpen, permissionOpen]);
  return {
    contextButton,
    contextOpen,
    setContextOpen,
    contextMenu,
    permissionButton,
    permissionMenu,
    permissionOpen,
    setPermissionOpen,
    modelButton,
    modelOpen,
    pickerId,
    setModelOpen,
    effortButton,
    picker,
  };
}
