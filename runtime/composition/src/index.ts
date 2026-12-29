import { readers } from './fact-binding.js';
import { wall, mark, status, drainAll } from './shared.js';
import { randomUUID } from 'node:crypto';
import {
  type Clock,
  type Assignment,
  type AgentConfig,
  type Identity,
  check,
  ensure,
  hash,
  terminal,
  validate,
} from '@omnioperator/rt-contracts';
import { Instances, configure, type Instance } from '@omnioperator/rt-core';
import { Book, clearSession, fresh, get } from '@omnioperator/rt-session';
import { Feed } from '@omnioperator/rt-events';
import { memory, sqlite } from '@omnioperator/rt-persistence';
import { Runner } from '@omnioperator/rt-loop';
import type { Gateway } from '@omnioperator/rt-gateway';
import { Catalog, type Binding } from '@omnioperator/rt-tools';
import { bindSession, type AgentClient, type SessionClient } from '@omnioperator/rt-sdk';
import { adopt } from '@omnioperator/rt-recovery';
import { WorkerHost, type Worker } from '@omnioperator/rt-worker';

export interface HostConfig {
  id: string;
  identity: Identity;
  config: AgentConfig;
  gateway: Gateway;
  bindings: readonly Binding[];
  summarize?: boolean;
}
export type RuntimeConfig = ({ directory: string; memory?: false } | { memory: true }) & {
  clock?: Clock;
  maxWorkers?: number;
};
export interface RuntimeHost {
  createAgent(config: HostConfig): Promise<AgentClient>;
  createWorker(config: HostConfig, workspace: string): Worker;
  close(): Promise<void>;
}
export function createRuntime(options: RuntimeConfig): RuntimeHost {
  const clock = options.clock ?? wall,
    workers = new WorkerHost(clock.now, options.maxWorkers);
  const store = options.memory ? memory() : sqlite(options.directory);
  const instances = new Instances();
  const sessions = new Map<string, { agent: string; client: SessionClient }>();
  const agents = new Map<string, AgentClient>();
  const agentClosings = new Map<string, Promise<void>>();
  const domains = new Map<string, string>();
  const owned = new Map<string, string>();
  let closing: Promise<void> | undefined;
  const open = () => ensure(!closing, 'CLOSED');
  try {
    for (const { id } of store.list()) {
      const d = store.read(id);
      if (d?.assignment) {
        owned.set(d.assignment.assignmentId, d.session.agentId);
        if (d.runs.some((r) => !terminal(r.view.state)))
          domains.set(d.assignment.workspaceBinding, d.assignment.assignmentId);
      }
    }
  } catch (e) {
    store.close();
    throw e;
  }
  function prepare(input: HostConfig) {
    open();
    check('Id', input.id);
    const { id, gateway } = input,
      identity = validate('rt01', input.identity);
    const config = configure(input.config),
      catalog = new Catalog(input.bindings);
    const summarize = input.summarize === true;
    ensure(config.definition.model === gateway.model, 'DENIED');
    catalog.describe(config.definition.tools);
    return { id, gateway, config, identity, catalog, summarize };
  }
  function connect(
    instance: Instance,
    host: ReturnType<typeof prepare>,
    id: string,
    assignment?: Assignment,
  ) {
    open();
    instance.active();
    check('Id', id);
    const { catalog, config, gateway, summarize } = host;
    const prior = sessions.get(id);
    if (prior) {
      ensure(prior.agent === host.id, 'DENIED');
      return prior.client;
    }
    const found = store.read(id);
    let session: import('@omnioperator/rt-contracts').Session;
    if (found) {
      ensure(found.session.agentId === host.id && found.binding === instance.binding, 'DENIED');
      ensure(
        assignment ? found.assignment && hash(assignment) === hash(found.assignment) : !found.assignment,
        'DENIED',
      );
      session = adopt(store, id, instance.binding, catalog, config.definition.tools, clock.now());
    } else {
      session = { id, agentId: host.id, owner: instance.owner, revision: 0, generation: 1 };
      store.create(fresh(session, instance.binding, assignment));
    }
    const feed = new Feed((after, n) => store.events(id, after, n));
    const book = new Book(store, session, clock.now, () => feed.notify());
    const runner = new Runner({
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
    let stopped: Promise<void> | undefined;
    const active = () => {
      open();
      instance.active();
      ensure(!stopped, 'CLOSED');
    };
    const client = bindSession({
      id,
      submit(text, key) {
        active();
        return runner.submit(text, key);
      },
      steer(run, text, key) {
        active();
        runner.submit(text, key, run);
      },
      getRun(run) {
        active();
        return status(book.read(), run);
      },
      subscribe(listener, after = 0, error) {
        active();
        return feed.subscribe(after, listener, error);
      },
      pause(run) {
        active();
        runner.control(run, 'pause');
      },
      resume(run) {
        active();
        runner.control(run, 'resume');
      },
      cancel(run) {
        active();
        runner.control(run, 'cancel');
      },
      checkpoint(run) {
        active();
        return book.change((d, emit) => mark(d, get(d, run), emit));
      },
      async inspect(run) {
        active();
        get(book.read(), run);
        runner.wake();
        await runner.idle();
        active();
        return status(book.read(), run);
      },
      clearSession() {
        active();
        clearSession(book);
      },
      close() {
        stopped ??= runner.close().finally(() => {
          feed.close();
          sessions.delete(id);
        });
        return stopped;
      },
    });
    readers.set(client, (run) => {
      active();
      return { run: get(book.read(), run), storage: options.memory ? 'memory' : 'persistent' };
    });
    sessions.set(id, { agent: host.id, client });
    // Worker admission calls submit (or inspects the existing run). Do
    // not wake an adopted Worker while cancellation can still win startup.
    if (!assignment) runner.wake();
    return client;
  }
  function build(host: ReturnType<typeof prepare>, assignment?: Assignment) {
    const { id, identity, catalog, gateway, config, summarize } = host;
    return instances.create(
      id,
      identity,
      config,
      hash([gateway.binding, catalog.fingerprint, summarize, assignment?.assignmentId ?? null]),
      {
        async stop() {
          await drainAll([...sessions.values()].filter((s) => s.agent === id).map((s) => s.client.close()));
        },
      },
    );
  }
  const api: RuntimeHost = {
    async createAgent(input) {
      const host = prepare(input);
      let inst: Instance;
      for (;;) {
        open();
        const pending = agentClosings.get(host.id);
        if (pending) {
          await pending;
          continue;
        }
        inst = await build(host);
        open();
        // Only a close of this Agent can be retried. Runtime shutdown,
        // binding conflicts and setup errors must propagate.
        if (!agentClosings.has(host.id)) break;
      }
      inst.active();
      const existing = agents.get(host.id);
      if (existing) return existing;
      let closing: Promise<void> | undefined;
      const agent: AgentClient = Object.freeze({
        view: () => inst.view(),
        openSession: (id: string = randomUUID()) => connect(inst, host, id),
        close: () => {
          if (closing) return closing;
          closing = inst.dispose().finally(() => {
            if (agents.get(host.id) === agent) agents.delete(host.id);
            if (agentClosings.get(host.id) === closing) agentClosings.delete(host.id);
          });
          agentClosings.set(host.id, closing);
          return closing;
        },
      });
      agents.set(host.id, agent);
      return agent;
    },
    createWorker(input, workspace) {
      const host = prepare(input);
      host.catalog.describe(host.config.definition.tools, workspace);
      return workers.createWorker({
        id: host.id,
        workspace,
        config: host.config,
        async start(a) {
          open();
          const owner = owned.get(a.assignmentId);
          ensure(!owner || owner === host.id, 'DENIED');
          const sessionId = hash(['worker', host.id, a.assignmentId]);
          if (a.deadline <= clock.now())
            ensure(owner === host.id && store.read(sessionId)?.runs.length, 'TIMEOUT');
          const hold = domains.get(workspace);
          ensure(!hold || hold === a.assignmentId, 'CONFLICT');
          const spec = {
            ...host,
            config: {
              ...host.config,
              definition: { ...host.config.definition, tools: a.allowedCapabilities },
              limits: a.budget,
            },
          };
          const instance = await build(spec, a);
          try {
            const client = connect(instance, spec, sessionId, a);
            owned.set(a.assignmentId, host.id);
            domains.delete(workspace);
            // The registry holds the inner session. Dispose only this
            // assignment's instance, whose stop hook drains that session.
            return bindSession({ ...client, close: () => instance.dispose() });
          } catch (error) {
            await instance.dispose();
            throw error;
          }
        },
      });
    },
    close() {
      if (!closing) {
        workers.seal();
        closing = instances.close().finally(() => store.close());
      }
      return closing;
    },
  };
  return Object.freeze(api);
}
