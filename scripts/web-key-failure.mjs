// Offline keyboard fixture only. Never reopen a daemon, rebind, or issue a
// command while investigating a failed delivery. Keep unknown observations null.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolvedIntent } from '../interfaces/web/src/intent.ts';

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

function correlate(write, items) {
  const matches = items.filter((i) => i.key === write.key);
  if (!matches.length) return 'unobserved';
  const [row] = matches;
  if (matches.length !== 1 || row.action !== write.action || row.trust !== write.trust) return 'mismatch';
  if (row.state === 'checking') return 'checking';
  return resolvedIntent(write, row)?.state ?? 'mismatch';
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
  const [usage, runs, host, recent] = await Promise.all([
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
    observe(async () => {
      const info = await p.inspect();
      const count = (rows) => (Array.isArray(rows) ? rows.length : null);
      return {
        unresolved: count(info.unresolved),
        reviews: count(info.reviews),
        operations: count(info.operations),
        bridges: info.bridges.map((b) => ({
          unresolved: Array.isArray(info.unresolved) ? info.unresolved.includes(b.run) : null,
          reconnected: typeof b.reconnected === 'boolean' ? b.reconnected : null,
          verified: typeof b.verified === 'boolean' ? b.verified : null,
        })),
      };
    }),
    observe(async () => {
      if (!writes.length) return null;
      const { trust, generation } = writes[0];
      if (
        ![trust, generation].every((n) => Number.isSafeInteger(n) && n > 0) ||
        !writes.every(
          (r) => r.trust === trust && r.generation === generation && typeof r.key === 'string' && r.key,
        )
      )
        return null;
      const { workbench } = await pkg('product-sdk', 'workbench-v1');
      const { items, next, total, tickets } = await workbench(
        { project, trust, generation, body: { action: 'recent', after: 0 } },
        root,
      );
      if (next !== null || items.length !== total || !Array.isArray(tickets)) return null;
      return { tickets: tickets.length, intents: writes.map((w) => correlate(w, items)) };
    }),
  ]);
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
