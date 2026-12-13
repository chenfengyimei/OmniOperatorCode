// P15 V4 host reference and content port. A descriptor alone conveys no execution authority.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { schemas, type Digest, type Id } from './generated.js';
import { hash } from './json.js';
import { boundary, requireValid, type Result } from './result.js';

export const partBytes = 1048576;
export interface ContentRef {
  readonly name: Digest;
  readonly size: number;
  readonly parts: readonly Digest[];
}
export interface ExecutionRef {
  readonly version: '4.0.0';
  readonly project: Id;
  readonly job: Id;
  readonly snapshot: Digest;
  readonly manifest: Digest;
  readonly workspaceRevision: number;
  readonly guest: Id;
  readonly bootId: Id;
  readonly generation: number;
  readonly toolchain: Digest;
  readonly inputs: Digest;
  readonly outputs: Digest;
  readonly delivery: Digest;
  readonly approval: Digest;
  readonly until: number;
}
export interface ContentAuthority {
  now(): number;
  current(binding: Digest): boolean;
  read(file: Digest, offset: number, size: number): Uint8Array;
}
export interface ContentPort {
  readonly binding: Digest;
  missing(have: ReadonlySet<Digest>): Result<Digest[]>;
  read(part: Digest): Result<Uint8Array>;
  close(): void;
}
const id = new RegExp(schemas.p01.$defs.Id.pattern);
const sha = new RegExp(schemas.p01.$defs.Digest.pattern);
function proof(s: string) {
  requireValid(typeof s === 'string' && sha.test(s));
}
function chunk(bytes: Uint8Array) {
  return bytesToHex(sha256(bytes));
}
function sequence(domain: string, values: string[]) {
  let level = values;
  while (level.length > 128) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 128) next.push(hash(domain + '.node', level.slice(i, i + 128)));
    level = next;
  }
  return hash(domain, [values.length, level]);
}
export function describeContent(name: Digest, bytes: Uint8Array): Result<ContentRef> {
  return boundary(() => {
    proof(name);
    requireValid(bytes instanceof Uint8Array && bytes.length <= 512 * partBytes, 'LIMIT');
    const parts: Digest[] = [];
    for (let i = 0; i < bytes.length; i += partBytes) parts.push(chunk(bytes.subarray(i, i + partBytes)));
    return { name, size: bytes.length, parts };
  });
}
function manifest(files: readonly ContentRef[]) {
  requireValid(Array.isArray(files) && files.length > 0 && files.length <= 50000, 'LIMIT');
  let total = 0;
  const names = new Set<string>();
  const leaves: string[] = [];
  for (const file of files) {
    requireValid(file && Object.keys(file).sort().join(',') === 'name,parts,size');
    const { name, size, parts } = file;
    proof(name);
    requireValid(
      !names.has(name) &&
        Number.isSafeInteger(size) &&
        size >= 0 &&
        Array.isArray(parts) &&
        parts.length === Math.ceil(size / partBytes),
    );
    total += size;
    requireValid(total <= 512 * partBytes, 'LIMIT');
    names.add(name);
    for (const part of parts) proof(part);
    leaves.push(hash('p15.file.v4', [name, size, sequence('p15.parts.v4', parts)]));
  }
  return sequence('p15.manifest.v4', leaves.sort());
}
export const manifestDigest = (files: readonly ContentRef[]) => boundary(() => manifest(files));
export function bindingOf(raw: ExecutionRef): Result<Digest> {
  return boundary(() => {
    requireValid(raw.version === '4.0.0', 'VERSION');
    const {
      version,
      project,
      job,
      snapshot,
      manifest,
      workspaceRevision,
      guest,
      bootId,
      generation,
      toolchain,
      inputs,
      outputs,
      delivery,
      approval,
      until,
    } = raw;
    for (const s of [project, job, guest, bootId]) requireValid(typeof s === 'string' && id.test(s));
    for (const s of [snapshot, manifest, toolchain, inputs, outputs, delivery, approval]) proof(s);
    for (const v of [workspaceRevision, generation, until]) requireValid(Number.isSafeInteger(v) && v > 0);
    const expected = {
      version,
      project,
      job,
      snapshot,
      manifest,
      workspaceRevision,
      guest,
      bootId,
      generation,
      toolchain,
      inputs,
      outputs,
      delivery,
      approval,
      until,
    };
    const digest = hash('p15.binding.v4', expected);
    requireValid(hash('p15.binding.v4', raw) === digest);
    return digest;
  });
}
export function openContent(
  ref: ExecutionRef,
  files: readonly ContentRef[],
  authority: ContentAuthority,
): Result<ContentPort> {
  return boundary(() => {
    const fp = bindingOf(ref);
    requireValid(fp.ok && ref.manifest === manifest(files), 'ISOLATION');
    const binding = fp.value,
      until = ref.until;
    const offsets = new Map<Digest, { name: Digest; offset: number; size: number }>();
    for (const file of files)
      for (const [i, part] of file.parts.entries()) {
        const offset = i * partBytes;
        offsets.set(part, { name: file.name, offset, size: Math.min(partBytes, file.size - offset) });
      }
    let closed = false,
      last = 0;
    function check() {
      const now = authority.now();
      if (closed || !Number.isSafeInteger(now) || now < last || now >= until || !authority.current(binding)) {
        closed = true;
        offsets.clear();
        requireValid(false, 'DENIED');
      }
      last = now;
    }
    check();
    const port: ContentPort = {
      binding,
      missing: (have) =>
        boundary(() => {
          check();
          return [...offsets.keys()].filter((k) => !have.has(k));
        }),
      read: (part) =>
        boundary(() => {
          check();
          const detail = offsets.get(part);
          requireValid(detail, 'DENIED');
          const bytes = authority.read(detail.name, detail.offset, detail.size);
          requireValid(bytes instanceof Uint8Array && bytes.byteLength === detail.size, 'CONFLICT');
          const data = Uint8Array.from(bytes);
          requireValid(data.length === detail.size && chunk(data) === part, 'CONFLICT');
          check();
          return data;
        }),
      close() {
        closed = true;
        offsets.clear();
      },
    };
    return Object.freeze(port);
  });
}
