import type {
  Goal,
  Plan,
  Task,
  Priority,
  Intervention,
  Artifact,
  Evidence,
  ProjectEvent,
  Checkpoint,
  MainInput,
  Acceptance,
  Budget,
} from '@omnioperator/ow-contracts';
export type GoalInput = Pick<Goal, 'objective' | 'criteria' | 'deadline' | 'priority' | 'budget'>;
export interface Report {
  goal: Goal;
  tasks: Task[];
  usage: Budget;
  acceptance: Acceptance[];
  summary?: string;
}
export type Control = (key: string, id: string, expected: number, target: 'task' | 'goal') => string[];
export interface ProjectClient {
  openMainSession(): { id: string; submit: ProjectClient['submit'] };
  submit(key: string, input: MainInput, goal?: GoalInput): Promise<string>;
  createGoal(key: string, spec: GoalInput): Goal;
  reviseGoal(key: string, id: string, revision: number, spec: GoalInput): Goal;
  getGoal(id: string): Goal;
  getPlan(id: string): Plan | undefined;
  getPlanHistory(id: string): Plan[];
  getTask(id: string): Task;
  listTasks(id?: string): Task[];
  explainTask(id: string): string[];
  pause: Control;
  resume: Control;
  cancel: Control;
  reprioritize(key: string, id: string, expected: number, priority: Priority): Task;
  requestIntervention(
    key: string,
    id: string,
    expected: number,
    kind: Intervention['kind'],
    reason: string,
    parent?: string,
  ): Intervention;
  getArtifact(id: string): Artifact;
  getEvidence(id: string): Evidence;
  subscribe(
    after: number,
    listener: (e: ProjectEvent) => void | Promise<void>,
    onError?: () => void,
  ): () => void;
  checkpoint(): Checkpoint;
  inspect(): { pending: string[]; generation: number; sequence: number };
  getReport(id: string): Report;
  close(): void;
}
/** A connection owns its subscriptions, never the lifecycle of the project supervisor. */
export function bindProject(source: ProjectClient): Readonly<ProjectClient> {
  let closed = false;
  const stops = new Set<() => void>();
  function open() {
    if (closed) throw Error('CLOSED');
  }
  const submit: ProjectClient['submit'] = (...a) => {
    open();
    return source.submit(...a);
  };
  const api: ProjectClient = {
    openMainSession() {
      open();
      return { id: source.openMainSession().id, submit };
    },
    submit,
    createGoal(...a) {
      open();
      return source.createGoal(...a);
    },
    reviseGoal(...a) {
      open();
      return source.reviseGoal(...a);
    },
    getGoal(id) {
      open();
      return source.getGoal(id);
    },
    getPlan(id) {
      open();
      return source.getPlan(id);
    },
    getPlanHistory(id) {
      open();
      return source.getPlanHistory(id);
    },
    getTask(id) {
      open();
      return source.getTask(id);
    },
    listTasks(id) {
      open();
      return source.listTasks(id);
    },
    explainTask(id) {
      open();
      return source.explainTask(id);
    },
    pause(...a) {
      open();
      return source.pause(...a);
    },
    resume(...a) {
      open();
      return source.resume(...a);
    },
    cancel(...a) {
      open();
      return source.cancel(...a);
    },
    reprioritize(...a) {
      open();
      return source.reprioritize(...a);
    },
    requestIntervention(...a) {
      open();
      return source.requestIntervention(...a);
    },
    getArtifact(id) {
      open();
      return source.getArtifact(id);
    },
    getEvidence(id) {
      open();
      return source.getEvidence(id);
    },
    subscribe(after, fn, error) {
      open();
      const off = source.subscribe(after, fn, error);
      stops.add(off);
      return () => {
        off();
        stops.delete(off);
      };
    },
    inspect() {
      open();
      return source.inspect();
    },
    checkpoint() {
      open();
      return source.checkpoint();
    },
    getReport(id) {
      open();
      return source.getReport(id);
    },
    close() {
      closed = true;
      for (const stop of stops) stop();
      stops.clear();
      source.close();
    },
  };
  return Object.freeze(api);
}
