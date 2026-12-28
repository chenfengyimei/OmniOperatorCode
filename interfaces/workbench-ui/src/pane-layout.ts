import type { Desk, Split } from './workspace-model.js';

type Box = { left: number; top: number; width: number; height: number };
type Size = Pick<Box, 'width' | 'height'>;
type Bounds = { vertical: boolean; min: number; after: number };
export type Cut = Omit<Bounds, 'after'> & {
  box: Box;
  split: Split;
  size: number;
  max: number;
  first: boolean;
};
export type Exact = {
  id: string;
  space: number;
  vertical: boolean;
  size: number;
  ratio: number;
  preview: boolean;
};
export const switchHeight = 36;
export const stripHeight = 42;

// A layout is a sequence of cuts, including insertions before existing panes.
// Measure the leaves first and only stack columns if their actual container
// cannot hold them. The persisted split tree and user ratios never change here.
function fit(desk: Desk, size: Size) {
  const leaves = desk.groups.map((group) => {
    const tab = group.tabs.find((t) => t.id === group.selected);
    const page = tab?.path[tab.at]?.page;
    const height = !tab?.id
      ? 280
      : page === 'changes' || page === 'results'
        ? 390
        : page === 'worker' || page === 'chat'
          ? 300
          : 200;
    return [group.id, { width: 286, height }] as const;
  });
  const columns = desk.splits.filter((s) => s.axis === 'vertical').reverse();
  // At most seven cuts. Prefer the fewest changes, preserving outer columns
  // first. On a narrow phone only the fully stacked candidate is useful.
  let best = Infinity;
  let result: Map<string, Bounds> | undefined;
  const count = 2 ** columns.length;
  for (let mask = size.width < 720 ? count - 1 : 0; mask < count; mask++) {
    const stack = columns.filter((_, i) => mask & (1 << i));
    if (stack.length >= best) continue;
    const minimum = new Map<string, Size>(leaves);
    const bounds = new Map<string, Bounds>();
    for (let i = desk.splits.length - 1; i >= 0; i--) {
      const s = desk.splits[i];
      if (!s) continue;
      const a = minimum.get(s.parent);
      const b = minimum.get(s.id);
      if (!a || !b) continue;
      const vertical = s.axis === 'vertical' && !stack.includes(s);
      const min = vertical ? Math.max(a.width, i === 0 ? 390 : 0) : a.height;
      const after = vertical ? Math.max(b.width, i === 0 ? 310 : 0) : b.height;
      bounds.set(s.id, { min, after, vertical });
      minimum.set(s.parent, {
        width: vertical ? min + after : Math.max(a.width, b.width),
        height: vertical ? Math.max(a.height, b.height) : min + after,
      });
    }
    const need = minimum.get(desk.root);
    if (need && need.width <= size.width && need.height <= size.height) {
      result = bounds;
      best = stack.length;
      if (!best) break;
    }
  }
  return result;
}

export function paneLayout(desk: Desk, size: Size, review: boolean, exact?: Exact) {
  const multiple = !!desk.splits.length && !desk.zoom;
  const bounds = multiple ? fit(desk, size) : undefined;
  const compact = multiple && !bounds;
  const top = compact ? switchHeight : 0;
  const frames = new Map<string, Box>([
    [
      desk.zoom || (compact ? desk.active : desk.root),
      {
        left: 0,
        top,
        width: size.width,
        height: Math.max(0, size.height - top),
      },
    ],
  ]);
  const cuts: Cut[] = [];
  if (bounds)
    for (const split of desk.splits) {
      const box = frames.get(split.parent);
      const required = bounds.get(split.id);
      if (!box || !required) continue;
      const { vertical, min, after } = required;
      const space = vertical ? box.width : box.height;
      const max = space - after;
      const first = split === desk.splits[0];
      const auto = review && vertical ? Math.round(space * 0.55) : Math.min(560, Math.round(space * 0.43));
      const preferred =
        exact?.id === split.id &&
        exact.space === space &&
        exact.vertical === vertical &&
        (exact.preview || exact.ratio === split.ratio)
          ? exact.size
          : desk.automatic && first
            ? space - auto
            : Math.round((space * split.ratio) / 100);
      const length = Math.max(min, Math.min(max, preferred));
      frames.set(split.parent, vertical ? { ...box, width: length } : { ...box, height: length });
      frames.set(
        split.id,
        vertical
          ? { ...box, left: box.left + length, width: space - length }
          : { ...box, top: box.top + length, height: space - length },
      );
      cuts.push({ box, split, vertical, size: length, min, max, first });
    }
  return { frames, cuts, compact };
}
