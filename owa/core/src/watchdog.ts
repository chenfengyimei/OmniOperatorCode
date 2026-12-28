export function watchdog(now: () => number, threshold = 30000) {
  const seen = new Map<string, { value: string; since: number; warned: boolean; repeated: number }>();
  function check(id: string, value: string, waiting = false, decision = false) {
    const before = seen.get(id);
    if (!before || before.value !== value || waiting) {
      seen.set(id, { value, since: now(), warned: false, repeated: 1 });
      return false;
    }
    if (decision) before.repeated++;
    if (before.warned || (before.repeated < 3 && now() - before.since < threshold)) return false;
    before.warned = true;
    return true;
  }
  return {
    check,
    stalled: (id: string) => seen.get(id)?.warned === true,
    release: (id: string) => seen.delete(id),
    size: () => seen.size,
  };
}
