// Offline keyboard fixture only. Never reopen a daemon, rebind, or issue a
// command while investigating a failed delivery. Keep unknown observations null.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolvedIntent } from '../interfaces/workbench-ui/src/intent.ts';

const stages = [
  'setup',
  'daemon',
  'connect',
  'open-project',
  'trust',
  'scan',
  'guest-binding',
  'model-configuration',
  'open-workbench',
  'pair',
  'plan',
  'build',
  'trace',
  'verify',
  'diff-feedback',
  'same-candidate',
  'resume-latest',
  'apply',
  'undo',
  'commit',
  'stale-feedback',
  'complete',
];
const actions = ['create', 'submit', 'decide', 'feedback', 'verify', 'prepare', 'confirm'];
const states = ['queued', 'paused', 'running', 'approval', 'completed', 'cancelled', 'failed', 'review'];
const reasons = ['FAILED', 'TEST_FAILED', 'REVIEW', 'DENIED', 'BUDGET', 'CONFLICT', 'UNAVAILABLE'];
const word = (allowed, value) => (allowed.includes(value) ? value : 'other');

async function observe(read) {
  let timer;
  try {
    const timeout = new Promise((resolve) => {
      timer = setTimeout(resolve, 3000, null);
    });
    return await Promise.race([read(), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function correlate(write, items, lost) {
  const matches = items.filter((i) => i.key === write.key);
  if (!matches.length) return 'unobserved';
  const [row] = matches;
  if (matches.length !== 1 || row.action !== write.action || row.trust !== write.trust) return 'mismatch';
  if (row.state === 'checking') return 'checking';
  const original = lost.find((r) => r.key === write.key && r.action === write.action);
  if (original?.ticket && original.ticket !== row.reference) return 'mismatch';
  return resolvedIntent(write, row)?.state ?? 'mismatch';
}

const buildEvents = [
  'run.running',
  'model.plan',
  'model.test',
  'model.read',
  'model.edit',
  'model.response',
  'model.reviewer',
  'run.completed',
  'run.failed',
  'run.cancelled',
  'run.review',
];

// PD11 records model events on the host before sending frames to the guest.
// Neither a model event nor a lost connection proves that a tool ran or stopped.
function bridgeEvents(page, info, project, run) {
  if (typeof run !== 'string' || !run || !page || page.more !== false || !Array.isArray(page.events))
    return null;
  if (page.cursor !== info.cursor || page.events.length !== info.cursor || info.cursor > 128) return null;
  const timeline = [];
  let start;
  for (const [i, e] of page.events.entries()) {
    if (e?.project !== project || e.sequence !== i + 1) return null;
    if (e.run !== run || !buildEvents.includes(e.kind)) continue;
    if (!Number.isSafeInteger(e.at) || e.at < 0) return null;
    if (e.kind === 'run.running') {
      if (start !== undefined) return null;
      start = e.at;
    }
    if (start === undefined || e.at - start < (timeline.at(-1)?.afterRunningMs ?? 0)) return null;
    timeline.push({ kind: e.kind, afterRunningMs: e.at - start });
  }
  return timeline.length ? timeline : null;
}

export async function keyboardFailure({ width, en, loseReplies, writes, lost }, stage, error, source) {
  const report = {
    status: 'incomplete',
    width,
    language: en ? 'en' : 'zh',
    planned: loseReplies ? 'loss' : 'keys',
    stage: word(stages, stage),
    errorClass: word(['AssertionError', 'TimeoutError', 'Error'], error?.name),
    intercepted: lost.map((r) => word(['prepare', 'confirm'], r.action)),
    sent: writes.map((r) => word(actions, r.action)),
    uniqueKeys: new Set(writes.map((r) => r.key)).size,
    usage: null,
    runs: null,
    host: null,
    recent: null,
  };
  if (!source) return report;
  const { client, p, project, pkg, root } = source;
  const { trust, generation } = writes[0] ?? {};
  const bound =
    [trust, generation].every((n) => Number.isSafeInteger(n) && n > 0) &&
    writes.every(
      (r) => r.trust === trust && r.generation === generation && typeof r.key === 'string' && r.key,
    );
  const [usage, runs, info, page, recent] = await Promise.all([
    observe(async () => {
      const u = await client.call('usage.get', { project });
      if (u.project !== project) return null;
      const { requests, tokens, reserved, unknown } = u;
      if (![requests, tokens, reserved, unknown].every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
      return { requests, tokens, reserved, unknown };
    }),
    observe(async () => {
      const rows = await client.call('runs.list', { project });
      if (!rows.every((r) => r.project === project)) return null;
      return rows.map((r) => ({
        mode: word(['ask', 'plan', 'build'], r.mode),
        state: word(states, r.state),
        reason: r.reason === undefined ? null : word(reasons, r.reason),
      }));
    }),
    observe(() => p.inspect()),
    bound ? observe(() => client.call('events.list', { project, after: 0, limit: 128 })) : null,
    observe(async () => {
      if (!bound) return null;
      const { workbench } = await pkg('product-sdk', 'workbench-v1');
      const { items, next, total, tickets } = await workbench(
        { project, trust, generation, body: { action: 'recent', after: 0 } },
        root,
      );
      if (next !== null || items.length !== total || !Array.isArray(tickets)) return null;
      return { tickets: tickets.length, intents: writes.map((w) => correlate(w, items, lost)) };
    }),
  ]);
  const count = (rows) => (Array.isArray(rows) ? rows.length : null);
  const host =
    bound && info?.generation === generation && Array.isArray(info.bridges)
      ? {
          unresolved: count(info.unresolved),
          reviews: count(info.reviews),
          operations: count(info.operations),
          bridges: info.bridges.map((b) => ({
            unresolved:
              typeof b?.run === 'string' && Array.isArray(info.unresolved)
                ? info.unresolved.includes(b.run)
                : null,
            // The legacy inspection flag maps to bridge-lost, not a successful reconnect.
            lossRecorded: typeof b?.reconnected === 'boolean' ? b.reconnected : null,
            verified: typeof b?.verified === 'boolean' ? b.verified : null,
            events: bridgeEvents(page, info, project, b?.run),
          })),
        }
      : null;
  return { ...report, usage, runs, host, recent };
}

export function saveKeyboardFailure(tmp, report) {
  // A shell can stop reading as soon as the process writes to stderr.
  // Persist the allowlisted summary first, without the location or original exception.
  try {
    writeFileSync(join(tmp, 'keyboard-failure.json'), JSON.stringify(report) + '\n', {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    });
    return true;
  } catch {
    return false;
  }
}
