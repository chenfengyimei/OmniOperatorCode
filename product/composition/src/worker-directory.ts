import type { Conversation, ProductRun } from '@omnioperator/pd-contracts';
import { requireThat, pending } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { creationRoots, behaviorTest, type Regression, testEntry, withinRoots } from './build-files.js';
import { componentSource, requestBody } from './build-target.js';

export type Member = { workerId: string; module: string; files: string[] };
export type Roster = { project: string; trust: number; session: string; run: string; members: Member[] };
type Stored = { roster: Roster; seal: string };

// Creation belongs to the most specific module directory. A root-level
// worker cannot create under a peer's directory or claim another file.
export function ownsNewPath(
  path: string,
  member: Member,
  team: Member[],
  scope: { files: string[]; createRoots?: string[]; regression?: Regression },
) {
  if (
    !withinRoots(path, scope.createRoots) ||
    (testEntry.test(path) && !behaviorTest(path, scope.regression)) ||
    scope.files.includes(path)
  )
    return false;
  const depth = (m: Member) => {
    let result = -1;
    for (const root of creationRoots(m.files)) {
      if (withinRoots(path, [root])) result = Math.max(result, root === '.' ? 0 : root.length);
    }
    return result;
  };
  const rank = depth(member);
  if (rank < 0) return false;
  const peers = team.filter((item) => item.workerId !== member.workerId);
  return !peers.some((peer) => depth(peer) > rank || peer.files.includes(path));
}

export function roster(db: Journal, trust: number, run: string) {
  const entry = db.get<Stored>('worker-roster', run);
  if (!entry) return;
  const r = entry.roster;
  requireThat(
    r.run === run && r.project === db.project && r.trust === trust && entry.seal === digest(r),
    'DENIED',
  );
  return r;
}

export function workerRowId(db: Journal, trust: number, role: string, identity: string) {
  return digest([db.project, trust, role, identity]);
}
export function workerPreference(db: Journal, id: string) {
  return (
    db.get<{ recycled: boolean; lifetime: 'long' | 'short' }>('worker-preference', id) ?? {
      recycled: false,
      lifetime: 'long' as const,
    }
  );
}

export function workerHistory(db: Journal, trust: number, session?: string) {
  return db
    .list<Stored>('worker-roster')
    .reverse()
    .flatMap(({ roster: r, seal }) => {
      if (
        r.trust !== trust ||
        r.project !== db.project ||
        (session && r.session !== session) ||
        digest(r) !== seal
      )
        return [];
      const job = db.get<ProductRun>('run', r.run);
      if (
        !job ||
        job.session !== r.session ||
        job.project !== r.project ||
        db.get<{ trust: number }>('binding', job.id)?.trust !== trust ||
        !['open', 'archived'].includes(db.get<Conversation>('conversation', r.session)?.state ?? '') ||
        !db.get('worker-thread', job.id)
      )
        return [];
      return r.members.map((member) => ({ member, job }));
    });
}

const topics = [
  ['auth', /登录|登陆|注册|验证码|鉴权|认证|\b(?:auth|login|register|authentication)\b/i],
  ['visualization', /可视化|图表|仪表盘|\b(?:chart[s]?|visualization|dashboard|viz)\b/i],
  ['frontend', /前端|网页|客户端|页面|界面|布局|样式|\b(?:ui|front[- ]?end|web|client|layout|style)\b/i],
  ['database', /数据[库表]|存储|\b(?:db|sql|database|storage)\b/i],
  ['backend', /后端|接口|服务端|\b(?:api|back[- ]?end|server)\b/i],
  ['payment', /支付|付款|\b(?:pay|payment)\b/i],
  ['settings', /设置|配置|\b(?:settings|config)\b/i],
] as const;

// Keep the path label for routing and history. Topic aliases only help
// match a request to concrete owners, never confer another owner's rights.
const aliases: Record<string, readonly string[]> = {
  frontend: ['web', 'client', 'ui', 'front-end', 'webapp', 'views', 'pages', 'components'],
  backend: ['api', 'server', 'back-end', 'http', 'rest'],
  visualization: ['chart', 'charts', 'viz', 'dashboard', 'dashboards', 'visualizations'],
  auth: ['login', 'authentication', 'identity'],
  database: ['db', 'storage', 'persistence'],
  payment: ['payments', 'billing', 'pay'],
  settings: ['config', 'preferences'],
};
export function moduleTopic(label: string) {
  const key = label.toLowerCase();
  return Object.entries(aliases).find(([, names]) => names.includes(key))?.[0] ?? key;
}

export function mentionedModules(text: string): string[] {
  const names = new Set<string>(topics.filter(([, pattern]) => pattern.test(text)).map(([name]) => name));
  if (/前后端|全栈|\bfull[- ]?stack\b/i.test(text)) {
    names.add('frontend');
    names.add('backend');
  }
  return [...names];
}
export function moduleSelector(text: string) {
  const topics = new Set(mentionedModules(text));
  const terms = new Set(text.toLowerCase().match(/[a-z0-9_][a-z0-9_-]*/g));
  return (label: string) => {
    const name = label.toLowerCase();
    if (topics.has(moduleTopic(name))) return true;
    // Match a complete custom directory name. "api" must not match "capital".
    if (terms.has(name) && (name.length > 2 || moduleTopic(name) !== name)) return true;
    return /[\p{Script=Han}]/u.test(name) && name.length >= 2 && text.includes(label);
  };
}

// Discovery uses semantic labels only. The assignment fallback below is
// deliberately unavailable to discovery: mentioning src must not widen scope.
export function moduleName(file: string, text = '', pages?: ReadonlySet<string>) {
  const parts = file.split('/');
  const path =
    parts.length > 1
      ? parts
          .slice(0, -1)
          .find(
            (s) =>
              !['src', 'lib', 'app', 'apps', 'packages', 'services', 'modules', 'features'].includes(
                s.toLowerCase(),
              ),
          )
      : '';
  const dir = file.slice(0, file.lastIndexOf('/') + 1);
  const pageScript = pages?.has(dir) && /^(?:index|main|app|script)\.[cm]?[jt]s$/i.test(parts.at(-1) ?? '');
  const name =
    path ||
    topics.find(([, regex]) => regex.test(parts.at(-1) ?? ''))?.[0] ||
    topics.find(([, regex]) => regex.test(text))?.[0] ||
    ((pageScript || componentSource.test(file) || /\.(html|css)$/i.test(file)) && 'frontend') ||
    (pages && dir.slice(0, -1)) ||
    file ||
    'project';
  return name.length <= 96 ? name : Array.from(name).slice(0, 96).join('');
}

// Run grouping and the reusable Worker directory must agree on the name.
// Scripts belong to a page only when that page is in the same directory.
export function assignmentNames(files: string[]) {
  const pages = new Set<string>();
  for (const file of files) if (/\.html$/i.test(file)) pages.add(file.slice(0, file.lastIndexOf('/') + 1));
  return (file: string, text = '') => moduleName(file, text, pages);
}

// Workstream affinity is a hint only. File scope is always derived from the
// current approved build, never from an older workstream or model output.
export function chooseWorkers(
  db: Journal,
  trust: number,
  job: ProductRun,
  input: string,
  groups: string[][],
  linked?: string,
) {
  const existing = roster(db, trust, job.id);
  if (existing) {
    requireThat(
      existing.session === job.session && digest(existing.members.map((m) => m.files)) === digest(groups),
      'CONFLICT',
    );
    return existing;
  }
  const text = requestBody(input);
  const history = workerHistory(db, trust);
  const preferred =
    linked ??
    /(?:@worker[:：]|worker\s+)([a-f0-9]{8}(?:-[a-f0-9-]{27})?)(?![a-z0-9-])/i.exec(text)?.[1]?.toLowerCase();
  const selected = new Set<string>();
  const assigned = assignmentNames(groups.flat());
  const members = groups.map((files, i) => {
    const name = assigned(files[0] ?? '', groups.length === 1 ? text : '');
    const owned = new Set(files);
    const explicit = i === 0 ? preferred : undefined;
    const matches = history.filter(
      ({ member: m, job: previous }) =>
        !selected.has(m.workerId) &&
        (previous.session === job.session ||
          (!!explicit && !pending(previous)) ||
          (workerPreference(db, workerRowId(db, trust, 'developer', m.workerId)).lifetime === 'long' &&
            previous.state === 'completed' &&
            ['applied', 'committed'].includes(
              db.get<{ state: string }>('applied', previous.id)?.state ?? '',
            ))),
    );
    const candidates = matches.filter(({ member: m }) => (explicit ? m.workerId.startsWith(explicit) : true));
    if (explicit && !linked)
      requireThat(new Set(candidates.map((c) => c.member.workerId)).size === 1, 'DENIED');
    const next = /新任务|另外一个|另开|重新派|new (?:task|worker)/i.test(text);
    const follow = /^(?:请)?(?:继续|接着|再试|重试|接下来|刚才|上次|continue\b|retry\b)/i.test(text.trim());
    let best = 0,
      id = linked && !i ? linked : undefined;
    if (!id && (!next || explicit))
      for (const { member: m, job: old } of candidates) {
        const local = job.session === old.session;
        let overlap = 0;
        for (const file of m.files) if (owned.has(file)) overlap++;
        const exact = overlap === files.length && files.length === m.files.length;
        const wanted = moduleTopic(name),
          prior = moduleTopic(m.module);
        const switched =
          topics.some(([id]) => id === wanted) && topics.some(([id]) => id === prior) && wanted !== prior;
        if (!explicit && switched && (!follow || !overlap)) continue;
        if (!explicit && !overlap && m.module !== name && !(follow && local && groups.length === 1)) continue;
        const score =
          (local ? 100 : 0) + (m.module === name ? 20 : 0) + (exact ? 40 : 0) + Math.min(10, overlap);
        if (explicit || score > best) {
          best = score;
          id = m.workerId;
        }
      }
    const workerId = id ?? db.id();
    selected.add(workerId);
    return { workerId, module: name, files };
  });
  return { project: db.project, trust, session: job.session, run: job.id, members };
}

export function saveRoster(db: Journal, r: Roster) {
  const old = roster(db, r.trust, r.run);
  requireThat(!old || digest(old) === digest(r), 'CONFLICT');
  if (!old)
    for (const member of r.members) {
      const id = workerRowId(db, r.trust, 'developer', member.workerId);
      const pref = workerPreference(db, id);
      if (pref.recycled) db.put('worker-preference', id, { ...pref, recycled: false });
    }
  db.put('worker-roster', r.run, { roster: r, seal: digest(r) });
}

export function memberFor(
  db: Journal,
  trust: number,
  source: { session: string; run: string; role: string; workerId?: string },
) {
  const r = roster(db, trust, source.run);
  if (!r || source.role !== 'developer') {
    requireThat(!source.workerId, 'DENIED');
    return;
  }
  const member = source.workerId ? r.members.find((m) => m.workerId === source.workerId) : r.members[0];
  requireThat(r.session === source.session && member, 'DENIED');
  return member;
}
