import { expect, test } from 'vitest';
import type { Result } from '@omnioperator/protocols';
import {
  bindingOf,
  describeContent,
  manifestDigest,
  openContent,
  partBytes,
  type ExecutionRef,
} from '@omnioperator/protocols/isolation-v4';

function take<T>(r: Result<T>) {
  if (!r.ok) throw Error(r.error.code);
  return r.value;
}
const sha = 'a'.repeat(64);
function fixture() {
  const bytes = new Uint8Array(partBytes * 2 + 7).fill(2);
  const file = take(describeContent(sha, bytes));
  const ref: ExecutionRef = {
    version: '4.0.0',
    project: 'proj',
    job: 'job',
    snapshot: sha,
    manifest: take(manifestDigest([file])),
    workspaceRevision: 1,
    guest: 'guest',
    bootId: 'boot',
    generation: 1,
    toolchain: sha,
    inputs: sha,
    outputs: sha,
    delivery: sha,
    approval: sha,
    until: 100,
  };
  const binding = take(bindingOf(ref));
  const host = { now: 1, valid: true, binding, reads: 0 };
  const authority = {
    now: () => host.now,
    current: (v: string) => host.valid && v === host.binding,
    read: (name: string, start: number, n: number) => {
      host.reads++;
      expect(name).toBe(sha);
      return bytes.subarray(start, start + n);
    },
  };
  const port = take(openContent(ref, [file], authority));
  const [head, , tail] = file.parts;
  if (!head || !tail) throw Error('incomplete fixture');
  return { bytes, file, ref, host, authority, port, head, tail };
}
test('P15 V4 transfers only missing unique chunks in manifest order without aliasing host data', () => {
  const { port, host, head, tail, bytes } = fixture();
  expect(take(port.missing(new Set()))).toEqual([head, tail]);
  expect(take(port.missing(new Set([head])))).toEqual([tail]);
  expect(port.read('b'.repeat(64)).ok).toBe(false);
  expect(host.reads).toBe(0);
  const final = take(port.read(tail));
  expect(final.length).toBe(7);
  final.fill(0);
  expect(bytes.at(-1)).toBe(2);
  expect(take(port.read(head)).length).toBe(partBytes);
  port.close();
  port.close();
  expect(port.read(tail).ok).toBe(false);
  expect(port.missing(new Set()).ok).toBe(false);
});
test('stale project, boot, job, approval, workspace revision or generation cannot reopen the channel', () => {
  const { file, ref, authority } = fixture();
  for (const patch of [
    { project: 'other' },
    { job: 'other' },
    { bootId: 'other' },
    { approval: 'b'.repeat(64) },
    { workspaceRevision: 2 },
    { generation: 2 },
    { manifest: sha },
    { version: '3.0.0' },
    { path: 'private' },
    { generation: 0 },
  ]) {
    expect(openContent({ ...ref, ...patch } as ExecutionRef, [file], authority).ok).toBe(false);
  }
});
test('manifest is order independent, rejects malformed parts and duplicate or shadowed files', () => {
  const { file } = fixture();
  const empty = take(describeContent('e'.repeat(64), new Uint8Array()));
  expect(take(manifestDigest([file, empty]))).toBe(take(manifestDigest([empty, file])));
  for (const files of [
    [],
    [file, file],
    [{ ...file, parts: [] }],
    [{ ...file, name: '../x' }],
    [{ ...file, dir: 'abs' }],
    [{ ...file, size: 512 * partBytes + 1 }],
  ])
    expect(manifestDigest(files).ok).toBe(false);
});
test('same size replacement, truncation and mid-read revocation fail before return', () => {
  const { bytes, host, port, tail, authority, ref, file } = fixture();
  bytes[bytes.length - 1] = 7;
  expect(port.read(tail)).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
  bytes.fill(2);
  const short = take(openContent(ref, [file], { ...authority, read: () => bytes.subarray(0, 6) }));
  expect(short.read(tail).ok).toBe(false);
  const revoke = take(
    openContent(ref, [file], {
      ...authority,
      read: (...args) => {
        host.valid = false;
        return authority.read(...args);
      },
    }),
  );
  expect(revoke.read(tail)).toMatchObject({ ok: false, error: { code: 'DENIED' } });
  host.valid = true;
  expect(revoke.read(tail).ok).toBe(false);
});
test('expired or regressed clock and superseded host permanently fence the existing port', () => {
  for (const change of [{ now: 0 }, { now: 100 }, { binding: 'retired' }, { valid: false }]) {
    const { host, port, tail } = fixture();
    const prior = { ...host };
    Object.assign(host, change);
    expect(port.read(tail).ok).toBe(false);
    Object.assign(host, prior);
    expect(port.read(tail).ok).toBe(false);
    expect(host.reads).toBe(0);
  }
});
