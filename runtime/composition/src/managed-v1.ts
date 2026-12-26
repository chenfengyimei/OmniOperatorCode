import { assignedObjective } from '@omnioperator/rt-gateway/turn-v1';
import { readers } from './fact-binding.js';
import { randomUUID } from 'node:crypto';
import {
  hash,
  ensure,
  terminal,
  check,
  validate,
  assertSafe,
  type Assignment,
  type RuntimeEvent,
} from '@omnioperator/rt-contracts';
import { configure } from '@omnioperator/rt-core';
import { Book, fresh, get } from '@omnioperator/rt-session';
import { Feed } from '@omnioperator/rt-events';
import { memory, sqlite } from '@omnioperator/rt-persistence';
import { Runner } from '@omnioperator/rt-loop';
import { Catalog } from '@omnioperator/rt-tools';
import { adopt, reconstruct } from '@omnioperator/rt-recovery';
import type { HostConfig, RuntimeConfig } from './index.js';
import { mark, status, wall } from './shared.js';

/** Only activate may adopt an older generation. Opening a handle has no external effects. */
export function createManagedRuntime(options: RuntimeConfig) {
  const clock = options.clock ?? wall,
    max = options.maxWorkers ?? 2;
  ensure(Number.isSafeInteger(max) && max > 0 && max <= 64);
  const store = options.memory ? memory() : sqlite(options.directory);
  const occupied = new Map<string, string>(),
    owners = new Map<string, string>();
  const handles = new Map<string, { busy(): boolean; drain(): Promise<void> }>();
  let closing: Promise<void> | undefined;
  try {
    for (const { id } of store.list()) {
      const d = store.read(id),
        a = d?.assignment;
      if (!a || !d) continue;
      ensure(!owners.has(a.assignmentId), 'CORRUPT');
      owners.set(a.assignmentId, id);
      if (d.runs.some((r) => !terminal(r.view.state))) {
        ensure(!occupied.has(a.workspaceBinding), 'CORRUPT');
        occupied.set(a.workspaceBinding, id);
      }
    }
  } catch (e) {
    store.close();
    throw e;
  }
  function openDormant(input: HostConfig, raw: Assignment) {
    ensure(!closing, 'CLOSED');
    const a = validate('rt14', raw),
      { assignmentId: key, workspaceBinding: workspace } = a;
    const { id: agentId, gateway } = input,
      owner = validate('rt01', input.identity),
      host = configure(input.config);
    check('Id', agentId);
    assertSafe(a.objective);
    assertSafe(a.acceptanceCriteria);
    const objective = assignedObjective(gateway, a.objective);
    const content = JSON.stringify({
      objective,
      inputs: a.inputReferences,
      criteria: a.acceptanceCriteria,
      format: a.outputContract,
    });
    // Long consultations need only the original user text. Preserve the
    // normal assignment envelope for tool-capable Workers and short turns.
    const initial =
      objective !== a.objective &&
      a.outputContract === 'text' &&
      !a.inputReferences.length &&
      !a.allowedCapabilities.length
        ? objective
        : content;
    ensure(Array.from(initial).length <= 65536, 'LIMIT');
    ensure(
      host.definition.id === a.agentDefinitionId &&
        host.definition.model === a.modelBinding &&
        gateway.model === a.modelBinding,
      'DENIED',
    );
    for (const k of Object.keys(host.limits) as (keyof Assignment['budget'])[])
      ensure(a.budget[k] <= host.limits[k], 'DENIED');
    ensure(
      a.allowedCapabilities.every((c) => host.definition.tools.includes(c)),
      'DENIED',
    );
    const config = configure({
      ...host,
      definition: { ...host.definition, tools: a.allowedCapabilities },
      limits: a.budget,
    });
    const catalog = new Catalog(input.bindings),
      summarize = input.summarize === true;
    catalog.describe(config.definition.tools, workspace);
    const id = hash(['worker', agentId, key]),
      run = hash([id, key]);
    const binding = hash([
      agentId,
      owner,
      config,
      hash([
        gateway.binding,
        catalog.fingerprint,
        summarize,
        key,
        ...(objective === a.objective ? [] : [hash(initial)]),
      ]),
    ]);
    ensure(!handles.has(key) && (!owners.has(key) || owners.get(key) === id), 'CONFLICT');
    const found = store.read(id);
    if (found) {
      ensure(found.binding === binding && found.assignment && hash(found.assignment) === hash(a), 'DENIED');
      reconstruct(found);
    }
    const feed = new Feed((after, n) => store.events(id, after, n));
    let book: Book | undefined,
      runner: Runner | undefined,
      closed = false,
      stopped: Promise<void> | undefined;
    function observe() {
      ensure(!closed && !closing, 'CLOSED');
      const d = store.read(id);
      return d?.runs.length ? status(d, run) : undefined;
    }
    const busy = () =>
      !!runner &&
      !closed &&
      !['paused', 'completed', 'failed', 'cancelled', 'waiting-approval', 'waiting-review'].includes(
        observe()?.state ?? '',
      );
    function capacity() {
      ensure([...handles.values()].filter((h) => h.busy()).length < max, 'LIMIT');
    }
    function active() {
      ensure(runner && !closed && !closing, 'CLOSED');
      return runner;
    }
    function activate() {
      ensure(!closed && !closing, 'CLOSED');
      if (runner) return run;
      const old = observe();
      if (old && terminal(old.state)) return run;
      ensure(old || clock.now() < a.deadline, 'TIMEOUT');
      ensure(!occupied.has(workspace) || occupied.get(workspace) === id, 'CONFLICT');
      capacity();
      const session = found
        ? adopt(store, id, binding, catalog, config.definition.tools, clock.now())
        : { id, agentId, owner, revision: 0, generation: 1 };
      if (!found) store.create(fresh(session, binding, a));
      occupied.set(workspace, id);
      owners.set(key, id);
      book = new Book(store, session, clock.now, () => feed.notify());
      runner = new Runner({
        book,
        feed,
        clock,
        gateway,
        config,
        catalog,
        id: randomUUID,
        checkpoint: mark,
        summarize,
      });
      if (old) runner.wake();
      else runner.submit(initial, key);
      return run;
    }
    function drain() {
      closed = true;
      stopped ??= (runner?.close() ?? Promise.resolve()).finally(() => {
        feed.close();
        handles.delete(key);
        book = undefined;
        runner = undefined;
      });
      return stopped;
    }
    handles.set(key, { busy, drain });
    const handle = Object.freeze({
      id,
      run,
      activate,
      observe,
      inspectOperations: () => observe()?.operations ?? [],
      subscribe: (fn: (event: RuntimeEvent) => void | Promise<void>, after = 0) =>
        feed.subscribe(after, (item) => {
          if ('event' in item) return fn(item.event);
        }),
      pause: () => active().control(run, 'pause'),
      resume: () => {
        if (!busy()) capacity();
        active().control(run, 'resume');
      },
      cancel: () => active().control(run, 'cancel'),
      idle: async () => {
        if (runner) await runner.idle();
        return observe();
      },
      notify: (requestId: string, reference: string) => {
        check('Id', requestId);
        if (reference.startsWith('{')) {
          const notice = JSON.parse(reference) as Record<string, unknown>;
          check('Id', notice['reference']);
          const text = notice['text'];
          ensure(
            Object.keys(notice).length === 2 && typeof text === 'string' && Array.from(text).length <= 32768,
            'INVALID',
          );
          assertSafe(text);
          active().submit(JSON.stringify({ notification: notice['reference'], text }), requestId, run);
        } else {
          check('Id', reference);
          active().submit(JSON.stringify({ notification: reference }), requestId, run);
        }
      },
      checkpoint: () => {
        active();
        ensure(book);
        const c = book.change((d, emit) => mark(d, get(d, run), emit));
        return { id: c.id, digest: c.digest, seq: c.seq };
      },
      drain,
      async release() {
        if (stopped) return stopped;
        const r = observe();
        ensure(
          (!runner && !r) || (r && terminal(r.state) && r.operations.every((o) => o.state === 'settled')),
          'CONFLICT',
        );
        await drain();
        if (occupied.get(workspace) === id) occupied.delete(workspace);
      },
    });
    readers.set(handle, (requested) => {
      ensure(!closed && !closing, 'CLOSED');
      ensure(requested === run, 'DENIED');
      const d = store.read(id);
      ensure(d && d.binding === binding, 'NOT_FOUND');
      return { run: get(d, run), storage: options.memory ? 'memory' : 'persistent' };
    });
    return handle;
  }
  return Object.freeze({
    openDormant,
    close() {
      closing ??= Promise.all([...handles.values()].map((h) => h.drain()))
        .then(() => {})
        .finally(() => store.close());
      return closing;
    },
  });
}
export type ManagedWorker = ReturnType<ReturnType<typeof createManagedRuntime>['openDormant']>;
