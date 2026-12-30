import { assignedObjective } from '@omnioperator/rt-gateway/turn-v1';
import { readers } from './fact-binding.js';
import { limits, mainInputs, workerTotals } from './dispatch-binding.js';
import { WorkerSlots } from './worker-slots.js';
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
import { adopt, reconstruct, interruptConsultation } from '@omnioperator/rt-recovery';
import type { HostConfig, RuntimeConfig } from './index.js';
import { drainAll, mark, status, wall } from './shared.js';

/** Only activate may adopt an older generation. Opening a handle has no external effects. */
export function createManagedRuntime(options: RuntimeConfig) {
  const clock = options.clock ?? wall,
    slots = new WorkerSlots(options.maxWorkers);
  const store = options.memory ? memory() : sqlite(options.directory);
  // Identity of the claim also fences late release from an older handle
  // for the same persisted assignment.
  const occupied = new Map<string, { id: string }>(),
    owners = new Map<string, string>();
  const handles = new Map<string, { drain(): Promise<void> }>();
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
        occupied.set(a.workspaceBinding, { id });
      }
    }
  } catch (e) {
    store.close();
    throw e;
  }
  function openDormant(input: HostConfig, raw: Assignment) {
    ensure(!closing, 'CLOSED');
    const main = mainInputs.delete(input);
    const allocation = workerTotals.get(input);
    workerTotals.delete(input);
    const a = validate('rt14', raw),
      { assignmentId: key, workspaceBinding: workspace } = a;
    const { id: agentId, gateway } = input,
      owner = validate('rt01', input.identity),
      host = configure(input.config);
    if (main)
      ensure(
        !host.definition.tools.length &&
          !input.bindings.length &&
          !a.allowedCapabilities.length &&
          !a.budget.tools &&
          a.budget.steps === 1 &&
          a.outputContract === 'text',
        'DENIED',
      );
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
    const identity = hash([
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
    // Existing journals have immutable identities. Their original allocation
    // is recovered by the coordinator from the OW13 contract and meter.
    // New rolling runs also pin the total here, even when it equals RT10.
    const binding =
      allocation && config.continueOnLimit && found?.binding !== identity
        ? hash(['worker.total.v1', identity, allocation])
        : identity;
    if (found) {
      ensure(found.binding === binding && found.assignment && hash(found.assignment) === hash(a), 'DENIED');
      reconstruct(found);
    }
    const feed = new Feed((after, n) => store.events(id, after, n));
    const slot = main ? undefined : slots.slot();
    let claim = occupied.get(workspace);
    let book: Book | undefined,
      runner: Runner | undefined,
      closed = false,
      releasable = false,
      stopped: Promise<void> | undefined;
    function current() {
      const d = store.read(id);
      return d?.runs.length ? status(d, run) : undefined;
    }
    function observe() {
      ensure(!closed && !closing, 'CLOSED');
      return current();
    }
    function canRelease() {
      const r = current();
      return (
        !r ||
        (terminal(r.state) &&
          r.operations.every((o) => o.state === 'settled' && o.result && o.result.effect !== 'unknown'))
      );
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
      ensure(!occupied.has(workspace) || occupied.get(workspace)?.id === id, 'CONFLICT');
      if (!old) slot?.admit();
      try {
        const session = found
          ? adopt(store, id, binding, catalog, config.definition.tools, clock.now())
          : { id, agentId, owner, revision: 0, generation: 1 };
        if (!found) store.create(fresh(session, binding, a));
        claim = { id };
        occupied.set(workspace, claim);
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
          ...(slot && { slot }),
          ...(allocation && { allocation }),
          summarize,
        });
        if (old) runner.wake();
        else runner.submit(initial, key);
        return run;
      } catch (error) {
        slot?.release();
        throw error;
      }
    }
    function drain() {
      if (stopped) return stopped;
      closed = true;
      stopped = (runner?.close() ?? Promise.resolve())
        .then(() => {
          releasable = canRelease();
        })
        .finally(() => {
          feed.close();
          handles.delete(key);
          book = undefined;
          runner = undefined;
        });
      return stopped;
    }
    handles.set(key, { drain });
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
      resume: () => active().control(run, 'resume'),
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
        if (!stopped) ensure(canRelease(), 'CONFLICT');
        await drain();
        ensure(releasable, 'CONFLICT');
        if (claim?.id === id && occupied.get(workspace) === claim) occupied.delete(workspace);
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
  const api = Object.freeze({
    openDormant,
    close() {
      closing ??= drainAll([...handles.values()].map((h) => h.drain())).finally(() => store.close());
      return closing;
    },
  });
  limits.set(api, (requested, prior) => {
    ensure(!closing && !handles.size, 'CONFLICT');
    const limit = slots.bind(requested);
    const hold = prior && occupied.get(prior.workspace);
    if (prior && hold && interruptConsultation(store, hold.id, prior.workspace, prior.sent, clock.now()))
      occupied.delete(prior.workspace);
    return limit;
  });
  return api;
}
export type ManagedWorker = ReturnType<ReturnType<typeof createManagedRuntime>['openDormant']>;
