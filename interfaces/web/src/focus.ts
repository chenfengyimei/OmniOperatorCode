import { useLayoutEffect, useState } from 'react';

export function useNarrow(width: number) {
  const [media] = useState(() => matchMedia('(max-width:' + width + 'px)'));
  const [matches, set] = useState(media.matches);
  useLayoutEffect(() => {
    const sync = () => set(media.matches);
    media.addEventListener('change', sync);
    sync();
    return () => media.removeEventListener('change', sync);
  }, [media]);
  return matches;
}

// Keep native tab order, including controls added during a refresh. Only
// wrap the two ends of an overlaid panel. Native dialogs own their own focus.
export function wrapTab(event: KeyboardEvent, root: HTMLElement | null) {
  if (!root || event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
  const selectable = 'button,input,textarea,select,a[href],summary,[tabindex]';
  const stops = [...root.querySelectorAll<HTMLElement>(selectable)].filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(':disabled') &&
      !el.closest('[inert],[hidden]') &&
      el.getClientRects().length &&
      getComputedStyle(el).visibility === 'visible',
  );
  const start = stops[0],
    end = stops.at(-1);
  if (!start || !end) return;
  if (!root.contains(document.activeElement) || document.activeElement === (event.shiftKey ? start : end)) {
    event.preventDefault();
    (event.shiftKey ? end : start).focus();
  }
}

// A landmark becomes a labelled modal only while it obscures another region.
export function panelSemantics(label: string, role: 'navigation' | 'complementary', overlaid: boolean) {
  return overlaid
    ? { role: 'dialog', 'aria-label': label, 'aria-modal': true }
    : { role, 'aria-label': label };
}
