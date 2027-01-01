import {
  externalHistory,
  externalRegistry,
  externalReceipt,
  type Envelope,
  type WebCommand,
  webMinor,
  boardPages,
  branchPage,
  branchPage36,
  budgetCenter,
  candidateFileLimit,
  extendedCandidateFileLimit,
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
  replyFile,
  threadPage,
  sessionDirectory,
  mergedHistory,
  threadPage53,
  toolTrace,
  turnPoint,
  turnPreview,
  workerSession,
  workerStep,
  workerThread,
  workerThread36,
  workerThread37,
  workerThread46,
  workerThread54,
  workerStep37,
  toolTrace37,
} from '@omnioperator/wb-contracts';
import { ensure } from './security.js';

function legacyText(value: string, limit: number) {
  const points = Array.from(value);
  return points.length <= limit ? value : points.slice(0, limit - 2).join('') + ' …';
}
function legacyInput(row: { input: string }) {
  row.input = legacyText(row.input, 8000);
}
function projection(body: WebCommand, value: unknown, minor: number, eventLinks: boolean) {
  const fileLimit =
    minor >= 54 ? extendedCandidateFileLimit : minor >= 39 ? candidateFileLimit : minor === 38 ? 1024 : 128;
  switch (body.action) {
    case 'externalSources': {
      const registry = externalRegistry(value);
      if (minor >= 48) return registry;
      // Pre-1.48 clients can inspect a Gitee route as a custom callback.
      // Adapter identity is immutable, so they cannot change its verifier.
      return {
        ...registry,
        sources: registry.sources.map(({ category: _, ...s }) =>
          s.adapter === 'gitee' ? { ...s, adapter: 'custom' } : s,
        ),
      };
    }
    case 'externalEvents': {
      const page = externalHistory(value);
      if (body.event !== undefined)
        ensure(
          minor >= 53 &&
            !body.after &&
            !body.filter &&
            page.next === null &&
            page.items.length === 1 &&
            page.items[0]?.id === body.event,
          'CONFLICT',
        );
      ensure(!body.after || page.next === null || page.next < body.after, 'CONFLICT');
      if (minor >= 51) return page;
      return {
        ...page,
        items: page.items.map(({ actions: _, community, category, ...row }) =>
          minor >= 50
            ? { ...row, category, ...(community && { community }) }
            : minor >= 48
              ? { ...row, category }
              : row,
        ),
      };
    }
    case 'externalSourceSave':
    case 'externalSourceChange':
    case 'externalSubscribe':
    case 'externalUnsubscribe':
    case 'externalRun':
    case 'externalTask':
      return externalReceipt(value);
    case 'review':
      // Older clients cannot distinguish a page manifest from a complete diff.
      ensure(minor >= 39 || !(value && typeof value === 'object' && 'patchPages' in value), 'VERSION');
      return value;
    case 'layout':
    case 'setLayout': {
      const view = layoutView(value);
      if (minor >= 34 || !view.layout) return view;
      const { root, groups, splits } = view.layout;
      const previous = groups.map((group) => ({
        ...group,
        tabs: group.tabs.map(({ bookmark, line, reviewPoint, ...tab }) => tab),
      }));
      if (minor !== 31) return layoutView32({ ...view, layout: { ...view.layout, groups: previous } });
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
      const continued = result.members.filter((m) => m.continuedIn !== undefined);
      ensure(
        [...result.members, ...result.steps].every((m) => m.files.length <= fileLimit),
        'VERSION',
      );
      ensure(minor >= 27 || result.members.length <= 4, 'VERSION');
      ensure(
        result.session === body.session &&
          result.run === body.run &&
          new Set(result.members.map((m) => m.workerId)).size === result.members.length &&
          (!continued.length ||
            (continued.length < result.members.length &&
              continued.every(
                (m) => m.continuedIn === continued[0]?.continuedIn && m.continuedIn !== result.run,
              ))) &&
          result.steps.every((step) => result.members.some((m) => m.workerId === step.workerId)),
        'CONFLICT',
      );
      if (minor < 52) for (const m of continued) delete m.continuedIn;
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
      const result = minor >= 37 ? workerStep37(value) : workerStep(value);
      if (minor < 35) {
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
      const result = minor >= 54 ? workerThread54(value) : workerThread46(value);
      if (minor < 46) {
        for (const call of result.calls) delete call.shell;
        workerThread37(result);
      }
      ensure(result.files.length <= fileLimit, 'VERSION');
      ensure((result.page?.offset ?? 0) === (body.offset ?? 0), 'CONFLICT');
      if (minor < 37) {
        delete result.page;
        workerThread36(result);
      }
      if (minor < 36) {
        legacyInput(result);
        for (const lane of [result.developer, result.reviewer]) {
          if (lane?.assignment) lane.assignment.objective = legacyText(lane.assignment.objective, 8192);
          if (lane?.report) lane.report.summary = legacyText(lane.report.summary, 8192);
        }
        workerThread(result);
      }
      if (minor < 35) {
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
      ensure(result.files.length <= fileLimit && result.writable.length <= fileLimit, 'VERSION');
      if (minor < 39) delete result.duration;
      if (minor < 45) delete result.terminal;
      // WB 1.42 adds a first-class native Windows PowerShell engine. Older
      // clients only know the generic `other` platform, so preserve their
      // closed enum while keeping the native value on current wires.
      if (minor < 42 && result.platform === 'windows') result.platform = 'other';
      return result;
    }
    case 'setPreferences': {
      if (minor >= 25 || !value || typeof value !== 'object' || !('followUp' in value)) return value;
      const { followUp: _, ...previous } = value;
      return previous;
    }
    case 'preferences': {
      if (minor >= 25) return preferences(value);
      if (value && typeof value === 'object' && 'followUp' in value) {
        const { followUp: _, ...previous } = value;
        value = previous;
      }
      if (minor >= 18) return preferences(value);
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
      if (minor >= 30) return result;
      const page29 = { ...result };
      if (result.selectedTuning) {
        const { contextPreset: _, ...options } = result.selectedTuning;
        page29.selectedTuning = options;
      }
      if (minor === 29) return page29;
      const page28 = { ...page29, items: result.items.map(({ reportedEfforts: _, ...row }) => row) };
      if (minor === 28) return page28;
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
          (files) => files.length <= fileLimit,
        ),
        'VERSION',
      );
      if (result.issue === 'superRequired') {
        ensure(body.mode === 'work' && result.kind === 'change', 'CONFLICT');
        if (minor < 43) return { ...result, issue: 'environment' };
      }
      return result;
    }
    case 'modelScope': {
      const scope = modelScope(value);
      const m = scope.model;
      // An older client cannot distinguish unlimited from exhausted.
      ensure(minor >= 47 || !m || (m.tokens > 0 && m.cost > 0), 'VERSION');
      return scope;
    }
    case 'turnPoint': {
      const result = turnPoint(value);
      ensure(result.run === body.run && result.session === body.session, 'CONFLICT');
      return result;
    }
    case 'thread': {
      const page28 = threadPage53(value);
      ensure(page28.current.id === body.session, 'CONFLICT');
      for (const turn of page28.items) {
        ensure(
          turn.session === body.session &&
            (!turn.externalEvent || (turn.mode === 'ask' && !turn.dispatch && !turn.routed)),
          'CONFLICT',
        );
        if (minor < 53 || !eventLinks) delete turn.externalEvent;
      }
      if (minor < 49 && page28.queue) {
        // A partial queue cannot be used as the order for a safe move.
        if (minor < 25) delete page28.queue;
        else ensure(page28.queue.length <= 64 && !page28.queue.some((row) => row.truncated), 'VERSION');
      }
      if (minor < 36) {
        page28.items.forEach(legacyInput);
        page28.branch.forEach(legacyInput);
        threadPage(page28);
      }
      if (minor >= 28) return page28;
      const { contextUsage: _context, ...page27 } = page28;
      if (minor === 27) return page27;
      const { budgetRequest: _budget, ...latest } = page27;
      if (minor === 26) return latest;
      const { family: _family, activeWork: _active, ...rest } = latest;
      const current = { ...rest, items: rest.items.map(({ dispatch: _, ...turn }) => turn) };
      if (minor === 25) return current;
      const { queue: _queue, ...prior } = current;
      const page = { ...prior, items: prior.items.map(({ routed: _, ...turn }) => turn) };
      if (minor === 23 || minor === 24) return page;
      const items = page.items.map(({ webPage: _, ...row }) => row);
      if (minor === 21 || minor === 22) return { ...page, items };
      return { ...page, items: items.map(({ delivery: _, ...row }) => row) };
    }
    case 'sessionDirectory': {
      const page = sessionDirectory(value, body.includeActivity);
      const count = page.sessions.length + page.workers.length;
      const end = body.after + count;
      ensure((!body.watermark && !body.after) || page.cursor === body.watermark, 'CONFLICT');
      ensure(
        count <= 128 &&
          end <= page.total &&
          (count > 0 || end === page.total) &&
          page.next === (end === page.total ? null : end),
        'CONFLICT',
      );
      return page;
    }
    case 'mergedHistory': {
      const page = mergedHistory(value);
      ensure(page.session === body.session, 'CONFLICT');
      return page;
    }
    case 'branchHistory': {
      const page = branchPage36(value);
      if (minor >= 36) return page;
      page.items.forEach(legacyInput);
      return branchPage(page);
    }
    case 'readiness': {
      const result = readiness(value);
      ensure(result.state !== 'declared' || result.files <= fileLimit, 'VERSION');
      return result;
    }
    case 'toolTrace': {
      const t = toolTrace37(value);
      ensure((t.page?.offset ?? 0) === (body.offset ?? 0), 'CONFLICT');
      if (minor < 37) {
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

// The host returns the current projection. Check the scope before exposing
// an older wire shape and never use a requested version to expand authority.
export function projectReply(e: Envelope, value: unknown, eventLinks = false) {
  const minor = webMinor(e.version);
  const checked = projection(e.body, value, minor, eventLinks);
  if (e.body.action === 'thread')
    ensure((checked as { current: { project: string } }).current.project === e.project, 'CONFLICT');
  const action = e.body.action;
  if (minor < 9 && action === 'modelScope') {
    const model = modelScope(checked).model;
    ensure(!model || model.provider === 'local' || model.provider === 'go', 'VERSION');
  }
  if (
    [
      'externalSources',
      'externalEvents',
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
    ].includes(action)
  ) {
    const page = checked as { project: string; trust: number; generation: number };
    ensure(
      page.project === e.project && page.trust === e.trust && page.generation === e.generation,
      'CONFLICT',
    );
  }
  return minor >= 14 ? checked : previousModes(action, checked);
}
