/** In-process contracts. Implementations must check object identity, ownership and liveness at runtime. */
import type * as P from './generated.js';
import type { Result } from './result.js';
import type { Target } from './policies.js';
import type { Kind, Packet, WireProtocol } from './codec.js';

declare const opaque: unique symbol;
type Token<Tag extends string> = { readonly [opaque]: Tag };
export type Handle = Token<'subject'>;
export type Admin<
  T extends 'identity' | 'grants' | 'approval' | 'review' | 'audit' | 'plugin' | 'diagnostics',
> = Token<T>;
export type Permit = Token<'permit'>;
export type Environment = Token<'environment'>;
export type RootHandle = Token<'root'>;
export type PathHandle = Token<'path'>;
export type ProcessHandle = Token<'process'>;
export type ProofHandle = Token<'proof'>;
export type Tx = Token<'transaction'>;
export type Channel = Token<'channel'>;
export type Subscription = Token<'subscription'> & { readonly state: 'active' | 'closed' | 'gap' };
export type Signal = { readonly aborted: boolean; onCancel(listener: () => void): () => void };
export type Reply<T> = Promise<Result<T>>;
export type Cleanup = () => Reply<void>;

export interface Codec {
  decode<P extends WireProtocol, K extends Kind<P>>(
    bytes: Uint8Array,
    protocol: P,
    kind: K,
  ): Result<Packet<P, K>>;
  encode(frame: unknown): Result<Uint8Array>;
  digest(domain: P.Id, value: unknown): Result<P.Digest>;
}
export interface FaultContext {
  traceId: P.Id;
  readableOperationId?: P.Id;
  uncertain?: boolean;
}
export interface Errors {
  mapFault(cause: unknown, context: FaultContext): P.Fault;
}

export interface Identity {
  bind(admin: Admin<'identity'>, subject: P.Subject, expiresAt: P.Time): Reply<Handle>;
  invalidate(admin: Admin<'identity'>, subject: P.Subject, expectedEpoch: P.Pos): Reply<P.Pos>;
  resolve(handle: Handle): Result<P.Binding>;
}
export type GrantSpec = Omit<P.Grant, 'id' | 'epoch' | 'status'>;
export interface Authorization {
  grant(admin: Admin<'grants'>, spec: GrantSpec): Reply<P.Grant>;
  revoke(admin: Admin<'grants'>, id: P.Id): Reply<P.Grant>;
  decide(admin: Admin<'approval'>, id: P.Id, fingerprint: P.Digest, allow: boolean): Reply<P.Approval>;
  check(binding: P.Binding, grantId: P.Id, target: Target, now: P.Time): Result<P.Grant>;
  permit(tx: Tx, operation: P.Operation, lease: P.Lease, attestation: P.Attestation): Result<Permit>;
}

export interface Lifecycle {
  start(): Reply<P.Health>;
  health(): Result<P.Health>;
  close(budgetMs?: P.Nat): Reply<P.CloseReport>;
  own(id: P.Id, cleanup: Cleanup): Result<void>;
}
export interface Registry {
  registerBatch(tx: Tx, providerId: P.Id, definitions: readonly P.Declaration[]): Result<P.Capability[]>;
  drain(tx: Tx, providerId: P.Id): Result<void>;
  remove(tx: Tx, providerId: P.Id): Result<void>;
  discover(handle: Handle, name: P.Id, targetId: P.Id): Reply<P.Capability[]>;
  resolve(ref: P.CapabilityRef): Result<P.Capability>;
}
export interface Execution {
  submit(handle: Handle, grantId: P.Id, request: P.Request): Reply<P.View>;
  get(handle: Handle, id: P.Id): Reply<P.View>;
  byKey(handle: Handle, key: P.Id): Reply<P.View>;
  cancel(handle: Handle, id: P.Id): Reply<P.View>;
}
export interface Events {
  subscribe(
    handle: Handle,
    grantId: P.Id,
    topic: P.Id,
    listener: (event: Readonly<P.Event>) => void | Promise<void>,
  ): Result<Subscription>;
  unsubscribe(subscription: Subscription): Result<void>;
  publishAfterCommit(source: P.Id, spaceId: P.Id, topic: P.Id, data: P.JsonObject): Result<void>;
}
export interface Messaging {
  send(
    handle: Handle,
    grantId: P.Id,
    key: P.Id,
    recipient: P.Subject,
    channel: P.Id,
    body: P.Json,
    ttlMs: P.Pos,
  ): Reply<P.Id>;
  receive(handle: Handle, grantId: P.Id, channel: P.Id): Reply<P.Delivery | undefined>;
  consume(
    handle: Handle,
    delivery: P.Delivery,
    apply: (message: Readonly<P.Message>) => Result<void>,
  ): Reply<P.Ack>;
  ack(handle: Handle, ack: P.Ack): Reply<void>;
}
export interface Tasks {
  createTask(handle: Handle, key: P.Id): Reply<P.Task>;
  readTask(handle: Handle, id: P.Id): Reply<P.Task>;
  cancelTask(handle: Handle, id: P.Id, expectedRevision: P.Pos): Reply<P.Task>;
  finishFailed(handle: Handle, id: P.Id, expectedRevision: P.Pos): Reply<P.Task>;
}

export interface State {
  read(tx: Tx, key: P.RecordKey): Result<P.Snapshot | undefined>;
  put(tx: Tx, key: P.RecordKey, expectedRevision: P.Nat, next: P.JsonObject): Result<P.Snapshot>;
  remove(tx: Tx, key: P.RecordKey, expectedRevision: P.Nat): Result<P.Snapshot>;
}
export type Work<T> = (tx: Tx) => Result<T>;
export interface Page {
  items: P.Snapshot[];
  next?: P.Id;
}
export interface Store {
  readonly info: Readonly<P.StoreInfo>;
  read<T>(fn: Work<T>): Reply<T>;
  write<T>(fn: Work<T>): Reply<T>;
  scan(tx: Tx, scope: Pick<P.RecordKey, 'spaceId' | 'owner'>, limit: P.Pos, afterId?: P.Id): Result<Page>;
  close(): Reply<void>;
}
export interface Persistence {
  open(root: RootHandle, bootId: P.Id): Reply<Store>;
}
export interface Resources {
  claim(tx: Tx, operation: P.Operation): Result<P.Lease>;
  renew(tx: Tx, lease: P.Lease): Result<P.Lease>;
  fence(tx: Tx, lease: P.Lease): Result<void>;
  release(tx: Tx, lease: P.Lease, proof: P.StopProof): Result<void>;
  inspect(spaceId: P.Id, targetId: P.Id): Result<P.Lease | undefined>;
}
export interface Recovery {
  recover(store: Store): Reply<P.RecoveryReport>;
  appendEvidence(admin: Admin<'review'>, proof: ProofHandle): Reply<P.Evidence>;
  resolveReview(
    admin: Admin<'review'>,
    reviewId: P.Id,
    expectedRevision: P.Pos,
    key: P.Id,
    evidenceIds: readonly P.Id[],
    finding: P.Decision['finding'],
  ): Reply<P.Decision>;
}

export interface Backend {
  probe(): Reply<P.Probe>;
  create(dispatch: P.Dispatch, permit: Permit): Reply<Environment>;
  execute(environment: Environment, signal: Signal): Reply<P.Outcome>;
  cancel(environment: Environment): Reply<void>;
  destroy(environment: Environment): Reply<P.StopProof>;
  inspect(operationId: P.Id): Reply<P.StopProof | undefined>;
}
export interface PluginScope {
  readonly handle: Handle;
  declare(definition: P.Declaration): Result<void>;
  own(id: P.Id, cleanup: Cleanup): Result<void>;
}
export type PluginFactory = (scope: PluginScope) => Reply<void>;
export interface Plugins {
  activate(admin: Admin<'plugin'>, manifest: P.Manifest, factory: PluginFactory): Reply<P.PluginView>;
  disable(admin: Admin<'plugin'>, id: P.Id): Reply<P.PluginView>;
  unload(admin: Admin<'plugin'>, id: P.Id): Reply<P.PluginView>;
}
export interface Configuration {
  resolveConfig(
    host?: Partial<P.Settings>,
    instance?: Partial<P.Settings>,
    previous?: P.ConfigSnapshot,
  ): Result<P.ConfigSnapshot>;
}
export interface Diagnostics {
  emit(record: P.Diagnostic): void;
  observe(sample: P.Sample): void;
  snapshot(admin: Admin<'diagnostics'>): Result<P.Sample[]>;
}
export interface Auditing {
  append(
    tx: Tx,
    entry: Omit<P.Audit, 'id' | 'sequence' | 'ordinal' | 'actor' | 'bootId' | 'at' | 'traceId'>,
  ): Result<P.Audit>;
  listAudit(admin: Admin<'audit'>, spaceId: P.Id, limit: P.Pos, cursor?: P.Cursor): Reply<P.AuditPage>;
}
export interface ClockSample {
  wallMs: P.Time;
  monoMs: P.Nat;
  trusted: boolean;
}
export interface Clock {
  sample(): ClockSample;
  waitUntil(monoMs: P.Nat, signal: Signal): Reply<void>;
}
export interface IdSource {
  newId(): Result<P.Id>;
}
export interface PathPolicy {
  resolveLocal(root: RootHandle, segments: readonly P.Id[]): Result<PathHandle>;
}
export interface RuntimeProbe {
  probe(handle: ProcessHandle): Reply<'alive' | 'stopped' | 'unknown'>;
  openLocal(endpoint: P.Id): Reply<Channel>;
}
