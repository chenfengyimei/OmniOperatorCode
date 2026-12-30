// The Worker can describe its last repair instead of the entire change.
// Inspect only a small, sealed, single-line replacement. Never send patch
// data to a model or introduce a literal that the author didn't supply.
type Review = { changes: { patch: string }[]; create?: string; patchPages?: unknown[] };
type SingleChange = { from: string; to: string };
export function singleNumberChange(review: Review | undefined): SingleChange | undefined {
  if (!review || review.create || review.patchPages || review.changes.length !== 1) return;
  const patch = review.changes[0]?.patch;
  if (!patch || patch.length > 4096) return;
  const lines = patch.replaceAll('\n\\ No newline at end of file\n', '\n').split('\n');
  const [, old, next] = lines;
  if (lines.length !== 4 || lines[3] !== '' || !old?.startsWith('-') || !next?.startsWith('+')) return;
  const scalar = /^([^\d]*?(?:\breturn\s+|[=:]\s*))(-?\d+(?:\.\d+)?)([\s;,)}\]]*)$/;
  const before = scalar.exec(old.slice(1));
  const after = scalar.exec(next.slice(1));
  if (
    !before ||
    !after ||
    before[1] !== after[1] ||
    before[3] !== after[3] ||
    !before[2] ||
    !after[2] ||
    before[2] === after[2]
  )
    return;

  return { from: before[2], to: after[2] };
}

export function changeSummary(text: string, change?: SingleChange) {
  if (!change) return text;
  return text.replace(
    /(?:从|由|\bfrom\b)\s*[`*]*(-?\d+(?:\.\d+)?)[`*]*\s*((?:(?:更改|修改|调整|改|变更|变|更新|设置|设|替换)(?:为|成|至|到)|to\b)\s*[`*]*(-?\d+(?:\.\d+)?))(?!\w|\.\d)/gi,
    (all: string, start: string, result: string, end: string, offset: number) => {
      if (end !== change.to || start === change.from) return all;
      if (
        /^from/i.test(all) &&
        !/\b(?:changed|updated|adjusted|fixed|set)\b[^.!?\n]{0,96}$/i.test(text.slice(0, offset))
      )
        return all;
      return result;
    },
  );
}
