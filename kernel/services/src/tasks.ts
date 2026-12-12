import * as P from '@omnioperator/protocols';
import { type Engine, type Unit, checked, owner, requireThat, take } from '@omnioperator/core';
import type { Pending } from '@omnioperator/contracts';
export class Tasks implements P.Tasks {
  readonly e: Engine;
  constructor(e: Engine) {
    this.e = e;
  }
  #read(t: Unit, s: P.Subject, id: string) {
    const task = t.need<P.Task>('task', checked('Id', id));
    requireThat(P.sameSubject(s, task.owner), 'NOT_FOUND');
    return task;
  }
  #save(t: Unit, task: P.Task, next: P.TaskState) {
    if (task.state !== next) take(P.transition('p10', task.state, next));
    task.state = next;
    task.updatedAt = t.now;
    task.revision++;
    checked('Task', task);
    t.set('task', task.id, task);
    return task;
  }
  async createTask(h: P.Handle, key: string) {
    return this.e.auth.withUser(h, true, (t, b) => {
      const k = owner(b.subject, checked('Id', key));
      const id = t.get<string>('task-key', k);
      if (id) return this.#read(t, b.subject, id);
      const task = checked('Task', {
        id: this.e.c.unique(t),
        owner: b.subject,
        state: 'open',
        revision: 1,
        attempts: [],
        cancelRequested: false,
        updatedAt: t.now,
      });
      t.insert('task-key', k, task.id);
      t.insert('task', task.id, task);
      return task;
    });
  }
  async readTask(h: P.Handle, id: string) {
    return this.e.auth.withUser(h, false, (t, b) => this.#read(t, b.subject, id));
  }
  attach(t: Unit, op: P.Operation) {
    const { taskId, retryOf } = op.request;
    if (!taskId) return;
    const task = this.#read(t, op.subject, taskId);
    requireThat(
      task.state === (retryOf ? 'retryable' : 'open') && task.attempts.at(-1) === retryOf,
      'CONFLICT',
    );
    task.attempts.push(op.id);
    this.#save(t, task, 'active');
  }
  settle(t: Unit, op: P.Operation, resolution?: P.Decision['finding']) {
    if (!op.request.taskId) return;
    const task = this.#read(t, op.subject, op.request.taskId);
    requireThat(op.receipt, 'CONFLICT');
    this.#save(t, task, take(P.taskSettlement(task, op.receipt, resolution)));
  }
  async cancelTask(h: P.Handle, id: string, expected: number) {
    return this.e.auth.withUser(h, true, (t, b) => {
      const task = this.#read(t, b.subject, id);
      if (task.state === 'cancelled') return task;
      requireThat(task.state !== 'succeeded' && task.state !== 'failed', 'CONFLICT');
      requireThat(checked('Pos', expected) === task.revision, 'STALE');
      if (task.cancelRequested) return task;
      task.cancelRequested = true;
      if (task.state === 'open' || task.state === 'retryable') return this.#save(t, task, 'cancelled');
      this.#save(t, task, task.state);
      const opId = task.attempts.at(-1);
      requireThat(opId, 'CONFLICT');
      if (task.state === 'active') this.e.journal.stop(t, t.need<Pending>('operation', opId), 'cancel');
      return this.#read(t, b.subject, id);
    });
  }
  async finishFailed(h: P.Handle, id: string, expected: number) {
    return this.e.auth.withUser(h, true, (t, b) => {
      const task = this.#read(t, b.subject, id);
      requireThat(task.state === 'retryable', 'CONFLICT');
      requireThat(checked('Pos', expected) === task.revision, 'STALE');
      return this.#save(t, task, 'failed');
    });
  }
}
