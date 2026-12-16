import { useLayoutEffect, useRef, useState } from 'react';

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

// Some WebKit configurations skip buttons entirely during native tabbing.
// Walk the visible controls in DOM order only for the two modal overlays.
// Recompute after each keypress because refreshed controls may disappear.
export function wrapTab(event: KeyboardEvent, root: HTMLElement | null) {
  if (!root || event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
  const selectable = 'button,input,textarea,select,a[href],summary,[tabindex]';
  const active = document.activeElement;
  const stops = [...root.querySelectorAll<HTMLElement>(selectable)].filter(
    (el) =>
      // A programmatically focused heading starts traversal at its own
      // position without adding a permanent tab stop to the panel.
      (el.tabIndex >= 0 || el === active) &&
      !el.matches(':disabled') &&
      !el.closest('[inert],[hidden]') &&
      el.getClientRects().length &&
      getComputedStyle(el).visibility === 'visible',
  );
  if (!stops.length) return;
  const index = stops.findIndex((el) => el === active);
  const direction = event.shiftKey ? -1 : 1;
  let current = index < 0 && event.shiftKey ? 0 : index;
  event.preventDefault();
  for (let i = 0; i < stops.length; i++) {
    current = (current + direction + stops.length) % stops.length;
    const next = stops[current];
    next?.focus();
    if (next === document.activeElement) return;
  }
}

// A landmark becomes a labelled modal only while it obscures another region.
export function panelSemantics(label: string, role: 'navigation' | 'complementary', overlaid: boolean) {
  return overlaid
    ? { role: 'dialog', 'aria-label': label, 'aria-modal': true }
    : { role, 'aria-label': label };
}

export function useReceiptHeading(active: boolean) {
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef(active);
  useLayoutEffect(() => {
    // The submit button is disabled or removed when the dialog closes.
    // Focus a non-action at dispatch, never on a late response or a remount.
    if (active && !previous.current) heading.current?.focus();
    previous.current = active;
  }, [active]);
  return heading;
}
