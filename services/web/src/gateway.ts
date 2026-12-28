import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { connect } from '@omnioperator/product-sdk';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import {
  boardPages,
  branchPage,
  branchPage36,
  budgetCenter,
  candidateFileLimit,
  buildDefaults,
  buildOptions,
  developmentTeam,
  layoutView,
  layoutView31,
  layoutView32,
  legacyPreferences,
  modelCatalogue,
  modelConnections,
  modelDiscovery,
  modelScope,
  personalProfile,
  preferences,
  readiness,
  reply,
  replyFile,
  threadPage,
  sessionDirectory,
  mergedHistory,
  threadPage36,
  toolTrace,
  turnPoint,
  turnPreview,
  workerSession,
  workerStep,
  workerThread,
  workerThread36,
  workerThread37,
  workerStep37,
  toolTrace37,
} from '@omnioperator/wb-contracts';
import { decode, ensure, type Mode, pairing, RepeatedWrite, route, type Scope } from './security.js';

export { decode, pairing } from './security.js';

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const fileCountFor = (version: string) =>
  version === '1.39.0' || version === '1.40.0' ? candidateFileLimit : version === '1.38.0' ? 1024 : 128;
const isCurrentVersion = (version: string) =>
  version === '1.35.0' ||
  version === '1.36.0' ||
  version === '1.37.0' ||
  version === '1.38.0' ||
  version === '1.39.0' ||
  version === '1.40.0';
function assets(dir: string) {
  const base = realpathSync(dir);
  const manifest = JSON.parse(readFileSync(join(base, 'manifest.json'), 'utf8')) as {
    build: string;
    files: Record<string, string>;
  };
  const table = new Map<string, { data: Buffer; type: string }>();
  for (const [path, hash] of Object.entries(manifest.files)) {
    ensure(path === 'index.html' || /^assets\/[a-zA-Z0-9_.-]+\.(js|css)$/.test(path), 'VERSION');
    const file = join(base, path);
    ensure(realpathSync(file) === file && lstatSync(file).isFile(), 'VERSION');
    const data = readFileSync(file);
    ensure(sha(data) === hash, 'VERSION');
    table.set(path === 'index.html' ? '/' : '/' + path, {
      data,
      type: path === 'index.html' ? 'text/html' : path.endsWith('.css') ? 'text/css' : 'text/javascript',
    });
  }
  ensure(table.has('/') && table.size >= 3 && /^[a-f0-9]{64}$/.test(manifest.build), 'VERSION');
  return { table, build: manifest.build };
}
function headers(res: ServerResponse) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'",
  );
}
// Enough for a fully escaped turn plus 32 feedback notes. Keep launcher
// form limits independent of the signed workbench protocol.
const maxRequest = 512 * 1024;
async function body(req: IncomingMessage, limit = 65536) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    const bytes = Buffer.from(part);
    size += bytes.length;
    ensure(size <= limit, 'BUDGET');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}
function emptyCursor(value: unknown, after: number) {
  return (
    !!value &&
    typeof value === 'object' &&
    'cursor' in value &&
    value.cursor === after &&
    'more' in value &&
    value.more === false &&
    'events' in value &&
    Array.isArray(value.events) &&
    value.events.length === 0
  );
}
function refused(error: unknown) {
  return error instanceof Error && (error.message === 'CONFLICT' || error.message === 'DENIED');
}
// Canonical paths belong to the local launcher. Only the nested scope can
// enter a page grant.
type Registration = { path: string; scope: Scope };
function legacyText(value: string, limit: number) {
  const points = Array.from(value);
  return points.length <= limit ? value : points.slice(0, limit - 2).join('') + ' …';
}
function legacyInput(row: { input: string }) {
  row.input = legacyText(row.input, 8000);
}
function projection(body: import('@omnioperator/wb-contracts').WebCommand, value: unknown, version: string) {
  switch (body.action) {
    case 'review':
      // Older clients cannot distinguish a page manifest from a complete diff.
      ensure(
        version === '1.39.0' ||
          version === '1.40.0' ||
          !(value && typeof value === 'object' && 'patchPages' in value),
        'VERSION',
      );
      return value;
    case 'layout':
    case 'setLayout': {
      const view = layoutView(value);
      if (version === '1.34.0' || isCurrentVersion(version) || !view.layout) return view;
      const { root, groups, splits } = view.layout;
      const previous = groups.map((group) => ({
        ...group,
        tabs: group.tabs.map(({ bookmark, line, reviewPoint, ...tab }) => tab),
      }));
      if (version !== '1.31.0')
        return layoutView32({ ...view, layout: { ...view.layout, groups: previous } });
      return layoutView31({
        ...view,
        layout: {
          root,
          splits,
          groups: previous.map((group) => ({
            ...group,
            tabs: group.tabs.map(({ kind, shortcuts, editor, task, tab, ...panel }) => panel),
          })),
        },
      });
    }
    case 'budgetCenter':
      return budgetCenter(value);
    case 'developmentTeam': {
      const result = developmentTeam(value);
      ensure(
        [...result.members, ...result.steps].every((m) => m.files.length <= fileCountFor(version)),
        'VERSION',
      );
      ensure(
        version === '1.27.0' ||
          version === '1.28.0' ||
          version === '1.29.0' ||
          version === '1.30.0' ||
          version === '1.31.0' ||
          version === '1.32.0' ||
          version === '1.33.0' ||
          version === '1.34.0' ||
          isCurrentVersion(version) ||
          result.members.length <= 4,
        'VERSION',
      );
      ensure(
        result.session === body.session &&
          result.run === body.run &&
          result.steps.every((step) => result.members.some((m) => m.workerId === step.workerId)),
        'CONFLICT',
      );
      return result;
    }
    case 'workerSession': {
      const result = workerSession(value);
      ensure(
        result.session === body.session &&
          result.run === body.run &&
          result.role === body.role &&
          result.id !== body.session,
        'CONFLICT',
      );
      return result;
    }
    case 'replyFile': {
      const file = replyFile(value);
      ensure(file.file === body.file && file.index === body.index && file.part === body.part, 'CONFLICT');
      return file;
    }
    case 'workerStep': {
      const result =
        version === '1.37.0' || version === '1.38.0' || version === '1.39.0' || version === '1.40.0'
          ? workerStep37(value)
          : workerStep(value);
      if (!isCurrentVersion(version)) {
        // Old clients cannot identify an excerpt. Omit oversized detail.
        if (result.source && result.source.length > 8192) result.source = null;
        if (result.patch && result.patch.length > 16384) result.patch = null;
      }
      ensure(
        result.session === body.session && result.run === body.run && result.ordinal === body.ordinal,
        'CONFLICT',
      );
      return result;
    }
    case 'workerThread': {
      const result = workerThread37(value);
      ensure(result.files.length <= fileCountFor(version), 'VERSION');
      ensure((result.page?.offset ?? 0) === (body.offset ?? 0), 'CONFLICT');
      if (version !== '1.37.0' && version !== '1.38.0' && version !== '1.39.0' && version !== '1.40.0') {
        delete result.page;
        workerThread36(result);
      }
      if (
        version !== '1.36.0' &&
        version !== '1.37.0' &&
        version !== '1.38.0' &&
        version !== '1.39.0' &&
        version !== '1.40.0'
      ) {
        legacyInput(result);
        for (const lane of [result.developer, result.reviewer]) {
          if (lane?.assignment) lane.assignment.objective = legacyText(lane.assignment.objective, 8192);
          if (lane?.report) lane.report.summary = legacyText(lane.report.summary, 8192);
        }
        workerThread(result);
      }
      if (!isCurrentVersion(version)) {
        result.calls = result.calls.slice(0, 32);
        result.operations = result.operations.slice(0, 64);
      }
      ensure(result.session === body.session && result.run === body.run, 'CONFLICT');
      return result;
    }
    case 'overview':
    case 'activity':
    case 'tasks':
    case 'execution': {
      const result = boardPages[body.action](value);
      ensure((!body.watermark && !body.after) || result.cursor === body.watermark, 'CONFLICT');
      ensure(result.next === null || result.next > body.after, 'CONFLICT');
      if (body.action === 'execution')
        ensure('flow' in result && result.flow === body.flow && result.run === body.run, 'CONFLICT');
      return result;
    }
    case 'personalProfile':
      return personalProfile(value);
    case 'buildDefaults':
      return buildDefaults(value);
    case 'buildOptions': {
      const result = buildOptions(value);
      ensure(
        result.files.length <= fileCountFor(version) && result.writable.length <= fileCountFor(version),
        'VERSION',
      );
      if (version !== '1.39.0' && version !== '1.40.0') delete result.duration;
      return result;
    }
    case 'setPreferences': {
      if (
        version === '1.27.0' ||
        version === '1.28.0' ||
        version === '1.29.0' ||
        version === '1.30.0' ||
        version === '1.31.0' ||
        version === '1.32.0' ||
        version === '1.33.0' ||
        version === '1.34.0' ||
        isCurrentVersion(version) ||
        version === '1.26.0' ||
        version === '1.25.0' ||
        !value ||
        typeof value !== 'object' ||
        !('followUp' in value)
      )
        return value;
      const { followUp: _, ...previous } = value;
      return previous;
    }
    case 'preferences': {
      if (
        version === '1.27.0' ||
        version === '1.28.0' ||
        version === '1.29.0' ||
        version === '1.30.0' ||
        version === '1.31.0' ||
        version === '1.32.0' ||
        version === '1.33.0' ||
        version === '1.34.0' ||
        isCurrentVersion(version) ||
        version === '1.26.0' ||
        version === '1.25.0'
      )
        return preferences(value);
      if (value && typeof value === 'object' && 'followUp' in value) {
        const { followUp: _, ...previous } = value;
        value = previous;
      }
      if (
        version === '1.18.0' ||
        version === '1.19.0' ||
        version === '1.20.0' ||
        version === '1.21.0' ||
        version === '1.22.0' ||
        version === '1.23.0' ||
        version === '1.24.0'
      )
        return preferences(value);
      if (!value || typeof value !== 'object' || Array.isArray(value)) return legacyPreferences(value);
      const { permission: _permission, ...legacy } = value as Record<string, unknown>;
      return legacyPreferences(legacy);
    }
    case 'modelConnections': {
      const result = modelConnections(value);
      ensure(
        body.includePermission
          ? !!body.session && result.permission?.session === body.session
          : !result.permission,
        'CONFLICT',
      );
      if (
        version === '1.30.0' ||
        version === '1.31.0' ||
        version === '1.32.0' ||
        version === '1.33.0' ||
        version === '1.34.0' ||
        isCurrentVersion(version)
      )
        return result;
      const page29 = { ...result };
      if (result.selectedTuning) {
        const { contextPreset: _, ...options } = result.selectedTuning;
        page29.selectedTuning = options;
      }
      if (version === '1.29.0') return page29;
      const page28 = { ...page29, items: result.items.map(({ reportedEfforts: _, ...row }) => row) };
      if (version === '1.28.0') return page28;
      const { capabilities: _cap, fallbackWindow: _fallback, selectedTuning: _tuning, ...prior } = page28;
      return prior;
    }
    case 'modelCatalogue':
      return modelCatalogue(value);
    case 'modelDiscover': {
      const result = modelDiscovery(value);
      ensure(result.connection === body.connection, 'CONFLICT');
      return result;
    }
    case 'turnPreview': {
      const result = turnPreview(value);
      ensure(
        [result.files, result.writable, result.required, result.covered].every(
          (files) => files.length <= fileCountFor(version),
        ),
        'VERSION',
      );
      return result;
    }
    case 'modelScope':
      return modelScope(value);
    case 'turnPoint': {
      const result = turnPoint(value);
      ensure(result.run === body.run && result.session === body.session, 'CONFLICT');
      return result;
    }
    case 'thread': {
      const page28 = threadPage36(value);
      if (
        version !== '1.36.0' &&
        version !== '1.37.0' &&
        version !== '1.38.0' &&
        version !== '1.39.0' &&
        version !== '1.40.0'
      ) {
        page28.items.forEach(legacyInput);
        page28.branch.forEach(legacyInput);
        threadPage(page28);
      }
      if (
        version === '1.28.0' ||
        version === '1.29.0' ||
        version === '1.30.0' ||
        version === '1.31.0' ||
        version === '1.32.0' ||
        version === '1.33.0' ||
        version === '1.34.0' ||
        isCurrentVersion(version)
      )
        return page28;
      const { contextUsage: _context, ...page27 } = page28;
      if (version === '1.27.0') return page27;
      const { budgetRequest: _budget, ...latest } = page27;
      if (version === '1.26.0') return latest;
      const { family: _family, activeWork: _active, ...rest } = latest;
      const current = { ...rest, items: rest.items.map(({ dispatch: _, ...turn }) => turn) };
      if (version === '1.25.0') return current;
      const { queue: _queue, ...prior } = current;
      const page = { ...prior, items: prior.items.map(({ routed: _, ...turn }) => turn) };
      if (version === '1.23.0' || version === '1.24.0') return page;
      const items = page.items.map(({ webPage: _, ...row }) => row);
      if (version === '1.21.0' || version === '1.22.0') return { ...page, items };
      return { ...page, items: items.map(({ delivery: _, ...row }) => row) };
    }
    case 'sessionDirectory':
      return sessionDirectory(value);
    case 'mergedHistory': {
      const page = mergedHistory(value);
      ensure(page.session === body.session, 'CONFLICT');
      return page;
    }
    case 'branchHistory': {
      const page = branchPage36(value);
      if (
        version === '1.36.0' ||
        version === '1.37.0' ||
        version === '1.38.0' ||
        version === '1.39.0' ||
        version === '1.40.0'
      )
        return page;
      page.items.forEach(legacyInput);
      return branchPage(page);
    }
    case 'readiness': {
      const result = readiness(value);
      ensure(result.state !== 'declared' || result.files <= fileCountFor(version), 'VERSION');
      return result;
    }
    case 'toolTrace': {
      const t = toolTrace37(value);
      ensure((t.page?.offset ?? 0) === (body.offset ?? 0), 'CONFLICT');
      if (version !== '1.37.0' && version !== '1.38.0' && version !== '1.39.0' && version !== '1.40.0') {
        ensure(!t.page, 'BUDGET');
        toolTrace(t);
      }
      ensure(body.run === t.run, 'CONFLICT');
      return t;
    }
    default:
      return value;
  }
}
// Pre-1.14 pages understand both execution routes as engineering runs.
// Never turn a direct default into implicit delegation on a legacy page.
function previousModes(action: string, value: unknown) {
  if (!value || typeof value !== 'object') return value;
  const legacy = (item: unknown) =>
    item && typeof item === 'object' && 'mode' in item && item.mode === 'work'
      ? { ...item, mode: 'build' }
      : item;
  if (
    ['overview', 'activity', 'tasks', 'thread'].includes(action) &&
    'items' in value &&
    Array.isArray(value.items)
  )
    return { ...value, items: value.items.map(legacy) };
  if (action === 'diagnostics' && 'unresolved' in value && Array.isArray(value.unresolved))
    return { ...value, unresolved: value.unresolved.map(legacy) };
  if (action === 'modelScope' && 'approval' in value) return { ...value, approval: legacy(value.approval) };
  if (action === 'preferences' && 'mode' in value && value.mode === 'work') return { ...value, mode: 'ask' };
  if (['execution', 'turnPoint', 'control', 'decide', 'verify'].includes(action)) return legacy(value);
  return value;
}
export async function startWeb(options: {
  assets: string;
  root?: string;
  // Providing a local approver opts this instance into manual pairing.
  notice?: (code: string) => void;
  requestDirectory?: () => void;
  confirmBrowser?: (origin: string, code: string, paths: string[], signal: AbortSignal) => Promise<boolean>;
  // Host callbacks take the canonical path of the verified source project.
  // Neither dialog accepts strings or options supplied by the browser.
  directories?: {
    choose: (
      current: string,
      signal: AbortSignal,
    ) => Promise<{ path: string; check: (path: string) => void } | undefined>;
    show: (current: string, signal: AbortSignal) => Promise<void>;
  };
  selectEngine?: (signal: AbortSignal) => Promise<undefined | { path: string; commit: () => void }>;
  invalidated?: (project: string) => void;
}) {
  const { table, build } = assets(options.assets);
  const shell = table.get('/')?.data.toString('utf8') ?? '';
  const landing = options.notice
    ? shell.replace('</head>', '<meta name="omni-manual" content="1"></head>')
    : options.confirmBrowser
      ? shell.replace('</head>', '<meta name="omni-native" content="1"></head>')
      : shell;
  const client = await connect(options.root ? { root: options.root } : {});
  const projects = new Map<string, Registration>();
  const sessions = pairing(build, Date.now, options.notice);
  const daemon = (await client.call('daemon.status', {})).id;
  let origin = '';
  let closing: Promise<void> | undefined;
  let nextHint = 0;
  let nextConfirmation = 0;
  let preferred: Registration | undefined;
  let dialog: AbortController | undefined;
  const waiting = new Map<string, AbortController>();
  function invalidate(entry: Registration) {
    // A delayed check must not remove a later registration, even when the
    // original directory has returned with the same trust revision.
    const { id } = entry.scope;
    if (projects.get(id) !== entry) return;
    projects.delete(id);
    sessions.forget(id);
    options.invalidated?.(id);
  }
  async function status(project: string, entry: Registration | undefined) {
    try {
      const info = await client.call('projects.status', { project });
      ensure(projects.get(project) === entry, 'LOCKED');
      if (entry && (!info.trusted || entry.scope.trust !== info.revision)) invalidate(entry);
      return info;
    } catch (error) {
      // A temporary I/O or transport failure cannot establish revocation.
      if (entry && refused(error)) invalidate(entry);
      throw error;
    }
  }
  async function register(
    path: string,
    trust = false,
    check?: (canonical: string, trusted: boolean) => void,
  ) {
    const target = resolve(path);
    const known = [...projects.values()].find((entry) => relative(entry.path, target) === '');
    const p = await client.projects.open({ path: target }).catch((error) => {
      if (known && refused(error)) invalidate(known);
      throw error;
    });
    if (known && known.scope.id !== p.info.id) {
      invalidate(known);
      throw Error('CONFLICT');
    }
    check?.(p.info.path, p.info.trusted);
    if (!p.info.trusted && trust) await p.trust(true);
    const previous = projects.get(p.info.id);
    const info = await status(p.info.id, previous);
    ensure(info.trusted);
    check?.(info.path, info.trusted);
    const current = projects.get(info.id);
    if (current) return { ...current.scope };
    return remember(info);
  }
  function remember(info: { id: string; path: string; revision: number }) {
    const scope = {
      id: info.id,
      name: basename(info.path)
        .replace(/[\p{Cc}\p{Cf}]/gu, '')
        .slice(0, 128),
      trust: info.revision,
    };
    projects.set(info.id, { path: info.path, scope });
    return { ...scope };
  }
  // Trust is persisted by the daemon registry. Rehydrate every trusted
  // project whenever a new gateway starts so the project switcher survives a
  // new workbench window and a gateway restart.
  const restoreTrusted = async () => {
    const known = (await client.call('projects.list', {})) as { id: string; path: string }[];
    for (const item of known.reverse()) {
      if (projects.size === 16) break;
      try {
        const info = await client.call('projects.status', { project: item.id });
        if (info.id === item.id && info.trusted && info.path === item.path) remember(info);
      } catch {
        // One stale or unavailable directory must not hide the other trusted
        // projects from a new workbench. The launcher can add it again after
        // the local path is repaired.
      }
    }
  };
  if (!options.notice) await restoreTrusted();
  function launchScopes(entry: Registration) {
    return [
      entry,
      ...[...projects.values()].filter((item) => !options.notice && item !== entry).slice(0, 15),
    ];
  }
  const checkDaemon = async () => {
    ensure(!closing, 'LOCKED');
    if ((await client.call('daemon.status', {})).id !== daemon) {
      sessions.revoke();
      throw Error('LOCKED');
    }
  };
  async function checkDirect(token: string, redeemed: boolean) {
    const scopes = sessions.directScope(token, redeemed);
    ensure(
      scopes.length > 0 &&
        scopes.every((scope) => {
          const entry = projects.get(scope.id);
          return !!entry && entry.scope.trust === scope.trust;
        }),
      'LOCKED',
    );
    await checkDaemon();
    for (const scope of scopes) {
      const entry = projects.get(scope.id);
      try {
        await status(scope.id, entry);
      } catch (error) {
        if (scope === scopes[0]) throw error;
        sessions.omitRestored(token, scope.id);
      }
      if (scope === scopes[0]) ensure(!closing && projects.get(scope.id) === entry, 'LOCKED');
    }
  }
  async function request(req: IncomingMessage, res: ServerResponse) {
    let id: string = randomUUID(),
      sent = false;
    headers(res);
    function json(value: unknown, status = 200) {
      const data = JSON.stringify(value);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(data);
    }
    try {
      ensure(!closing && req.headers.host === origin.slice(7) && req.socket.remoteAddress === '127.0.0.1');
      ensure(
        !req.headers['x-forwarded-for'] && !req.headers['forwarded'] && !req.headers['x-forwarded-host'],
      );
      if (req.method === 'GET') {
        if (req.url === '/info') {
          if (
            !options.notice &&
            req.headers['x-omni-reconnect'] === '1' &&
            (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin')
          ) {
            res.setHeader('X-Omni-Reconnect', sessions.challenge());
            res.setHeader('X-Omni-Navigation', '1');
          }
          return json({
            instance: sessions.instance,
            version: '1.0.0',
            versions: [
              '1.0.0',
              '1.1.0',
              '1.2.0',
              '1.3.0',
              '1.4.0',
              '1.5.0',
              '1.6.0',
              '1.7.0',
              '1.8.0',
              '1.9.0',
              '1.10.0',
              '1.11.0',
              '1.12.0',
              '1.13.0',
              '1.14.0',
              '1.15.0',
              '1.16.0',
              '1.17.0',
              '1.18.0',
              '1.19.0',
              '1.20.0',
              '1.21.0',
              '1.22.0',
              '1.23.0',
              '1.24.0',
              '1.25.0',
              '1.26.0',
              '1.27.0',
              '1.28.0',
              '1.29.0',
              '1.30.0',
              '1.31.0',
              '1.32.0',
              '1.33.0',
              '1.34.0',
              '1.35.0',
              '1.36.0',
              '1.37.0',
              '1.38.0',
              '1.39.0',
              '1.40.0',
            ],
            build,
          });
        }
        const asset = table.get(req.url ?? '');
        if (!asset) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': asset.type + '; charset=utf-8' });
        res.end(req.url === '/' ? landing : asset.data);
        return;
      }
      // A private launcher document can navigate here exactly once. A null
      // Origin alone is never trusted. There is no CORS or project RPC here.
      if (req.method === 'POST' && req.url === '/launch') {
        ensure(
          req.headers.origin === 'null' &&
            req.headers['content-type'] === 'application/x-www-form-urlencoded' &&
            (!req.headers['sec-fetch-mode'] || req.headers['sec-fetch-mode'] === 'navigate') &&
            (!req.headers['sec-fetch-dest'] || req.headers['sec-fetch-dest'] === 'document') &&
            !req.headers['content-encoding'] &&
            !req.headers['transfer-encoding'] &&
            req.headers['content-length'] === '71',
        );
        const form = (await body(req)).toString('utf8');
        ensure(/^launch=[a-f0-9]{64}$/.test(form));
        const token = form.slice(7);
        await checkDirect(token, false);
        ensure(shell.includes('</head>'), 'VERSION');
        const proof = sessions.redeem(token);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          (options.notice ? shell : landing).replace(
            '</head>',
            '<meta name="omni-launch" content="' + proof + '"></head>',
          ),
        );
        return;
      }
      ensure(
        req.method === 'POST' &&
          req.url === route &&
          req.headers.origin === origin &&
          req.headers['content-type'] === 'application/json' &&
          (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin') &&
          !req.headers['content-encoding'] &&
          !req.headers['transfer-encoding'] &&
          Number(req.headers['content-length']) <= maxRequest,
      );
      const raw = await body(req, maxRequest);
      ensure(!closing, 'LOCKED');
      const e = decode(raw);
      id = e.request;
      let launch = req.headers['x-omni-launch']?.toString();
      const reload = req.headers['x-omni-reload']?.toString();
      const sequence = req.headers['x-omni-sequence']?.toString();
      const browser = req.headers['x-omni-browser']?.toString();
      const challenge = req.headers['x-omni-reconnect']?.toString();
      const navigation = req.headers['x-omni-navigation']?.toString();
      const leave = req.headers['x-omni-leave']?.toString();
      const confirm = req.headers['x-omni-confirm']?.toString();
      if (confirm !== undefined) {
        // This branch only asks the local user. Neither the project list nor
        // the confirmation text, command or executable comes from the web.
        ensure(
          !options.notice &&
            options.confirmBrowser &&
            e.body.action === 'pair' &&
            (e.version === '1.11.0' ||
              e.version === '1.12.0' ||
              e.version === '1.13.0' ||
              e.version === '1.14.0' ||
              e.version === '1.15.0' ||
              e.version === '1.16.0' ||
              e.version === '1.17.0' ||
              e.version === '1.18.0' ||
              e.version === '1.19.0' ||
              e.version === '1.20.0' ||
              e.version === '1.21.0' ||
              e.version === '1.22.0' ||
              e.version === '1.23.0' ||
              e.version === '1.24.0' ||
              e.version === '1.25.0' ||
              e.version === '1.26.0' ||
              e.version === '1.27.0' ||
              e.version === '1.28.0' ||
              e.version === '1.29.0' ||
              e.version === '1.30.0' ||
              e.version === '1.31.0' ||
              e.version === '1.32.0' ||
              e.version === '1.33.0' ||
              e.version === '1.34.0' ||
              isCurrentVersion(e.version)) &&
            e.instance === sessions.instance &&
            e.build === build &&
            [
              launch,
              reload,
              sequence,
              browser,
              challenge,
              navigation,
              leave,
              req.headers['x-omni-proof'],
            ].every((v) => v === undefined),
        );
        const code = sessions.consume(confirm);
        ensure(preferred && projects.get(preferred.scope.id) === preferred, 'UNAVAILABLE');
        ensure(!dialog && Date.now() >= nextConfirmation, 'BUDGET');
        nextConfirmation = Date.now() + 5000;
        const targets = launchScopes(preferred);
        const pending = sessions.prepareLaunch(
          targets.map((t) => t.scope),
          () => {},
        );
        const controller = new AbortController();
        dialog = controller;
        const cancel = () => controller.abort();
        res.once('close', cancel);
        const ready = () =>
          !closing &&
          !controller.signal.aborted &&
          !res.destroyed &&
          targets.every((t) => projects.get(t.scope.id) === t);
        try {
          await checkDirect(pending.token, false);
          ensure(ready(), 'LOCKED');
          const confirmed = await options.confirmBrowser(
            origin,
            code,
            targets.map((t) => t.path),
            controller.signal,
          );
          ensure(confirmed, 'DENIED');
          ensure(ready(), 'LOCKED');
          launch = sessions.redeem(pending.token);
          await checkDirect(launch, true);
          ensure(ready(), 'LOCKED');
        } catch (error) {
          pending.cancel();
          throw error;
        } finally {
          res.off('close', cancel);
          dialog = undefined;
        }
      }
      if (launch !== undefined && confirm === undefined) {
        ensure(e.body.action === 'pair' && e.instance === sessions.instance && e.build === build);
        await checkDirect(launch, true);
      }
      const message = sessions.accept(e, origin, req.headers['x-omni-proof']?.toString(), raw, {
        ...(launch !== undefined ? { launch } : {}),
        ...(reload !== undefined ? { reload } : {}),
        ...(sequence !== undefined ? { sequence } : {}),
        ...(browser !== undefined ? { browser } : {}),
        ...(challenge !== undefined ? { challenge } : {}),
        ...(navigation !== undefined ? { navigation } : {}),
        ...(leave !== undefined ? { leave } : {}),
      });
      if ('response' in message) {
        if ('recheck' in message && message.recheck) {
          // No project names leave the gateway until the signed new page's
          // original project registrations and daemon have been rechecked.
          await checkDaemon();
          for (const scope of message.recheck) {
            const entry = projects.get(scope.id);
            ensure(entry && entry.scope.trust === scope.trust, 'LOCKED');
            await status(scope.id, entry);
            ensure(projects.get(scope.id) === entry, 'LOCKED');
          }
          message.validate?.();
        }
        if (message.direct) res.setHeader('X-Omni-Direct', '1');
        if (message.sequenced) res.setHeader('X-Omni-Sequence', '1');
        return json(reply({ ok: true, request: id, result: message.response }));
      }
      const { scope } = message;
      const entry = projects.get(scope.id);
      ensure(entry && entry.scope.trust === scope.trust, 'LOCKED');
      await checkDaemon();
      const checkProject = async () => {
        try {
          await status(scope.id, entry);
        } catch (error) {
          ensure(projects.get(scope.id) === entry, 'LOCKED');
          throw error;
        }
        checkSession();
      };
      function checkSession() {
        ensure(
          !closing &&
            projects.get(scope.id) === entry &&
            sessions.list().some((row) => row.id === e.connection && row.claimed),
          'LOCKED',
        );
      }
      async function dispatch(params: Parameters<typeof workbench>[0]) {
        try {
          return await workbench(params, options.root);
        } catch (error) {
          // A root change may race dispatch. Only a separate status check
          // distinguishes it from an ordinary command revision conflict.
          if (refused(error)) await checkProject();
          throw error;
        }
      }
      await checkProject();
      if ('selection' in message) {
        ensure(options.requestDirectory, 'UNAVAILABLE');
        const now = Date.now();
        ensure(now >= nextHint, 'BUDGET');
        nextHint = now + 10000;
        options.requestDirectory();
        return json(reply({ ok: true, request: id, result: { notified: true } }));
      }
      if (message.directory) {
        const native = options.directories;
        ensure(message.directory === 'chooseEngine' || native, 'UNAVAILABLE');
        ensure(!dialog, 'BUDGET');
        const controller = new AbortController();
        dialog = controller;
        const cancel = () => controller.abort();
        const check = () => {
          message.check();
          ensure(
            !res.destroyed && !controller.signal.aborted && !closing && projects.get(scope.id) === entry,
            'INTERRUPTED',
          );
        };
        const verifySource = async () => {
          check();
          await checkDaemon();
          await checkProject();
          await dispatch({
            project: scope.id,
            trust: scope.trust,
            generation: e.generation ?? 0,
            body: { action: 'open' },
          });
          check();
        };
        res.once('close', cancel);
        const monitor = setInterval(() => {
          try {
            check();
          } catch {
            cancel();
          }
        }, 300);
        try {
          await verifySource();
          if (message.directory === 'chooseEngine') {
            ensure(options.selectEngine, 'UNAVAILABLE');
            const selection = await options.selectEngine(controller.signal);
            if (!selection) return json(reply({ ok: true, request: id, result: { cancelled: true } }));
            await verifySource();
            const known = (await client.call('projects.list', {})) as { path: string }[];
            for (const item of known) {
              for (const distance of [
                relative(item.path, selection.path),
                relative(selection.path, item.path),
              ])
                ensure(
                  distance === '..' || distance.startsWith('..' + sep) || isAbsolute(distance),
                  'DENIED',
                );
            }
            check();
            sent = true;
            selection.commit();
            return json(reply({ ok: true, request: id, result: { registered: true } }));
          }
          ensure(native, 'UNAVAILABLE');
          if (message.directory === 'showDirectory') {
            await native.show(entry.path, controller.signal);
            check();
            return json(reply({ ok: true, request: id, result: { shown: true } }));
          }
          const selected = await native.choose(entry.path, controller.signal);
          check();
          if (!selected) return json(reply({ ok: true, request: id, result: { cancelled: true } }));
          await verifySource();
          selected.check(selected.path);
          const project = await register(selected.path, true, (actual, trusted) => {
            check();
            selected.check(actual);
            if (!trusted) sent = true;
          });
          await verifySource();
          const target = projects.get(project.id);
          ensure(target && target.scope.trust === project.trust, 'CONFLICT');
          await status(project.id, target);
          check();
          ensure(projects.get(project.id) === target, 'CONFLICT');
          selected.check(target.path);
          message.attach(project);
          return json(reply({ ok: true, request: id, result: { project } }));
        } finally {
          clearInterval(monitor);
          res.off('close', cancel);
          dialog = undefined;
        }
      }
      if (message.params.body.action === 'confirm' && message.mode !== 'work') {
        const t = (await dispatch({
          ...message.params,
          body: { action: 'ticket', ticket: message.params.body.ticket },
        })) as { kind: string };
        ensure((t.kind === 'commit' ? 'git' : 'delivery') === message.mode);
        checkSession();
      }
      sent = 'key' in e.body;
      let value = await dispatch(message.params);
      const command = message.params.body;
      // Only the time of the response is negotiable. Never wait on a write,
      // a session body, an advancing watermark or another reader's request.
      if (
        req.headers['prefer'] === 'wait=2' &&
        command.action === 'events' &&
        command.session === undefined &&
        emptyCursor(value, command.after) &&
        !waiting.has(e.connection) &&
        !closing &&
        !res.destroyed
      ) {
        const controller = new AbortController();
        const cancel = () => controller.abort();
        waiting.set(e.connection, controller);
        res.once('close', cancel);
        try {
          const deadline = performance.now() + 2000;
          for (let round = 0; round < 9; round++) {
            if (performance.now() + 200 > deadline) break;
            await delay(200, undefined, { signal: controller.signal });
            checkSession();
            await checkDaemon();
            await checkProject();
            if (controller.signal.aborted || performance.now() >= deadline) break;
            // The same signed project, trust revision and host generation are
            // required on every read. There is no cache or detached subscriber.
            value = await dispatch(message.params);
            if (!emptyCursor(value, command.after)) break;
          }
        } finally {
          res.off('close', cancel);
          waiting.delete(e.connection);
        }
      }
      await checkDaemon();
      await checkProject();
      const checked = projection(e.body, value, e.version);
      if (
        e.version !== '1.17.0' &&
        e.version !== '1.20.0' &&
        e.version !== '1.21.0' &&
        e.version !== '1.22.0' &&
        e.version !== '1.23.0' &&
        e.version !== '1.24.0' &&
        e.version !== '1.25.0' &&
        e.version !== '1.26.0' &&
        e.version !== '1.27.0' &&
        e.version !== '1.28.0' &&
        e.version !== '1.29.0' &&
        e.version !== '1.30.0' &&
        e.version !== '1.31.0' &&
        e.version !== '1.32.0' &&
        e.version !== '1.33.0' &&
        e.version !== '1.34.0' &&
        !isCurrentVersion(e.version) &&
        e.version !== '1.19.0' &&
        e.version !== '1.18.0' &&
        e.version !== '1.16.0' &&
        e.version !== '1.15.0' &&
        e.version !== '1.14.0' &&
        e.version !== '1.13.0' &&
        e.version !== '1.12.0' &&
        e.version !== '1.11.0' &&
        e.version !== '1.10.0' &&
        e.version !== '1.9.0' &&
        command.action === 'modelScope'
      ) {
        const model = modelScope(checked).model;
        ensure(!model || model.provider === 'local' || model.provider === 'go', 'VERSION');
      }
      if (
        [
          'sessionDirectory',
          'mergedHistory',
          'overview',
          'activity',
          'tasks',
          'execution',
          'turnPoint',
          'developmentTeam',
          'workerThread',
          'workerSession',
          'workerStep',
          'replyFile',
          'layout',
          'setLayout',
        ].includes(command.action)
      ) {
        const page = checked as { project: string; trust: number; generation: number };
        ensure(
          page.project === e.project && page.trust === e.trust && page.generation === e.generation,
          'CONFLICT',
        );
      }
      const result = message.finish(
        e.version === '1.14.0' ||
          e.version === '1.15.0' ||
          e.version === '1.16.0' ||
          e.version === '1.17.0' ||
          e.version === '1.18.0' ||
          e.version === '1.19.0' ||
          e.version === '1.20.0' ||
          e.version === '1.21.0' ||
          e.version === '1.22.0' ||
          e.version === '1.23.0' ||
          e.version === '1.24.0' ||
          e.version === '1.25.0' ||
          e.version === '1.26.0' ||
          e.version === '1.27.0' ||
          e.version === '1.28.0' ||
          e.version === '1.29.0' ||
          e.version === '1.30.0' ||
          e.version === '1.31.0' ||
          e.version === '1.32.0' ||
          e.version === '1.33.0' ||
          e.version === '1.34.0' ||
          isCurrentVersion(e.version)
          ? checked
          : previousModes(command.action, checked),
      );
      return json(reply({ ok: true, request: id, result }));
    } catch (error) {
      if (res.destroyed) return;
      const reason = closing && !sent ? 'LOCKED' : error instanceof Error ? error.message : '';
      if (req.url === '/launch' && req.method === 'POST') {
        if (!options.notice && reason === 'LOCKED') {
          // An expired or already redeemed file must never supply a new
          // proof. Show the same unprivileged shell as the local address.
          res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(landing);
          return;
        }
        res.writeHead(reason === 'LOCKED' ? 401 : 403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('本次打开请求已失效。请在本机启动终端核对项目，输入 open 打开新窗口。');
        return;
      }
      const code = [
        'LOCKED',
        'DENIED',
        'CONFLICT',
        'BUDGET',
        'VERSION',
        'INVALID',
        'UNAVAILABLE',
        'APPROVAL',
        'REVIEW',
        'INTERRUPTED',
      ].includes(reason)
        ? reason
        : 'FAILED';
      return json(
        reply({
          ok: false,
          request: id,
          error: code,
          accepted: sent || error instanceof RepeatedWrite ? 'unknown' : 'no',
        }),
        code === 'LOCKED' ? 401 : code === 'DENIED' ? 403 : 409,
      );
    }
  }
  const server = createServer(
    { maxHeaderSize: 8192, requestTimeout: 12000, headersTimeout: 6000, keepAliveTimeout: 2500 },
    (req, res) => void request(req, res).catch(() => res.destroy()),
  );
  server.maxConnections = 32;
  await new Promise<void>((ok, no) => {
    server.once('error', no);
    server.listen(0, '127.0.0.1', ok);
  });
  const addr = server.address();
  ensure(addr && typeof addr === 'object');
  origin = 'http://127.0.0.1:' + addr.port;
  return {
    origin,
    build,
    instance: sessions.instance,
    register,
    // A second local CLI can select an already trusted project by ID. Do
    // not accept a path, a trust decision or a mode from its launch request.
    async registerTrusted(id: string, revision: number) {
      await checkDaemon();
      const info = await status(id, projects.get(id));
      ensure(info.trusted && info.revision === revision && info.id === id, 'LOCKED');
      const scope = await register(info.path);
      ensure(scope.id === id && scope.trust === revision && !closing, 'LOCKED');
      return scope;
    },
    prepareLaunch(id: string, cleanup: () => void) {
      const entry = projects.get(id);
      ensure(!closing && entry, 'LOCKED');
      const grant = sessions.prepareLaunch(
        launchScopes(entry).map((item) => item.scope),
        cleanup,
      );
      preferred = entry;
      return grant;
    },
    localProjects: () => new Map([...projects].map(([id, entry]) => [id, entry.path])),
    forget(id: string) {
      ensure(projects.delete(id));
      sessions.forget(id);
    },
    list: sessions.list,
    revoke: sessions.revoke,
    allow: (code: string, mode: Mode, ids?: string[]) => {
      const scopes = [...projects.values()]
        .map((entry) => entry.scope)
        .filter((s) => !ids || ids.includes(s.id));
      ensure(scopes.length > 0 && (!ids || ids.length === scopes.length));
      sessions.allow(code, mode, scopes);
    },
    close() {
      if (closing) return closing;
      sessions.revoke();
      dialog?.abort();
      for (const controller of waiting.values()) controller.abort();
      // Drain finished responses briefly. A half-open browser connection must
      // not retain the profile lock. Accepted operations belong to the daemon.
      closing = new Promise<void>((resolve) => {
        server.close(() => {
          clearTimeout(deadline);
          resolve();
        });
        const deadline = setTimeout(() => server.closeAllConnections(), 250);
      }).finally(() => client.close());
      return closing;
    },
  };
}
