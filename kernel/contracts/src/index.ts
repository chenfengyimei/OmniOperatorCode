import type * as P from '@omnioperator/protocols';

export interface Rows {
  readonly wall: number;
  readonly sequence: number;
  get(table: string, key: string): string | undefined;
  all(table: string): [string, string][];
  put(table: string, key: string, value: string): void;
  remove(table: string, key: string): void;
}
export interface Database extends P.Store {
  atomic<T>(write: boolean, fn: (rows: Rows, token: P.Tx) => P.Result<T>): P.Result<T>;
  stateFor(scope: Pick<P.RecordKey, 'spaceId' | 'owner'>): P.State;
}
export interface BackendBinding {
  readonly adapter: P.Backend;
  readonly backendId: P.Id;
  readonly revision: P.Pos;
  issue(dispatch: P.Dispatch): P.Permit;
}
export interface Validator {
  readonly input: P.Digest;
  readonly output: P.Digest;
  accepts(value: P.JsonObject): boolean;
  returns(value: P.Json): boolean;
}
export interface Definition {
  declaration: P.Declaration;
  validator: Validator;
}
export type AdminRole = keyof AdminMap;
export interface AdminMap {
  identity: P.Admin<'identity'>;
  grants: P.Admin<'grants'>;
  approval: P.Admin<'approval'>;
  review: P.Admin<'review'>;
  audit: P.Admin<'audit'>;
  plugin: P.Admin<'plugin'>;
  diagnostics: P.Admin<'diagnostics'>;
}
export type Principal = { role: AdminRole; actor: P.Subject };
export type TrustedPlugin = {
  manifest: P.Manifest;
  factory: P.PluginFactory;
  validators: readonly Validator[];
  spaceId: string;
};
export type Reconcile = (grant: Readonly<P.Grant>) => boolean;
export type Finding = Pick<P.Evidence, 'source' | 'proof' | 'finding' | 'reviewId'> &
  Pick<P.Lease, 'operationId' | 'bootId' | 'targetId' | 'fence' | 'spaceId'>;
export type Verification = (handle: P.ProofHandle) => P.Result<Finding>;
export type Entry = Omit<P.Audit, 'id' | 'sequence' | 'ordinal' | 'at' | 'traceId' | 'bootId'>;
export type Pending = {
  op: P.Operation;
  order: number;
  config: P.Digest;
  depth: number;
  backendId: string;
  backendRevision: number;
  effect: P.Declaration['effect'];
  reviewId?: string;
  resolution?: P.Decision['finding'];
};
type DeliveryTransitions = (typeof P.machines)['p09'];
export type MessageStatus = {
  state: DeliveryTransitions[keyof DeliveryTransitions][number];
  number: number;
  code?: P.Code;
};
export type ClientPorts = {
  execution: P.Execution;
  events: Pick<P.Events, 'subscribe' | 'unsubscribe'>;
  registry: Pick<P.Registry, 'discover'>;
  tasks: P.Tasks;
  messages: Omit<P.Messaging, 'consume'> & {
    consume(handle: P.Handle, delivery: P.Delivery): P.Reply<P.Ack>;
    status(handle: P.Handle, id: string): P.Reply<MessageStatus>;
  };
};
