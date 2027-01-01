// Emit the exact JSON spelling of an entry without requiring its escaped
// content to fit in one JS string. Paths have already passed pathOf in the
// engineering host. Do not split a surrogate pair at a chunk boundary.
export function* candidateEntryChunks(path: string, text: string) {
  const width = 64 * 1024;
  if (text.length <= width) {
    yield JSON.stringify([path, text]);
    return;
  }
  yield '[' + JSON.stringify(path) + ',"';
  for (let start = 0; start < text.length; ) {
    let end = Math.min(start + width, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end++;
    yield JSON.stringify(text.slice(start, end)).slice(1, -1);
    start = end;
  }
  yield '"]';
}
