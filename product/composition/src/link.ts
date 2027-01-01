import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { validate } from '@omnioperator/pd-contracts';
import { frameLimit, requireThat } from '@omnioperator/product-core';
import { guestTimeoutMs } from './turn-budget.js';

export const checksum = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

// The guest still expects content replies during transfer. It can only
// consume renewals once it switches to the execution reader.
export function executionRenewals(
  id: string,
  binding: string,
  verification: boolean,
  live: () => boolean,
  send: (frame: { type: 'renew' }) => void,
) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  function close() {
    closed = true;
    clearInterval(timer);
  }
  return {
    get started() {
      return timer !== undefined;
    },
    accept(message: Record<string, unknown>) {
      requireThat(!closed && live(), 'DENIED');
      const kind = message['type'];
      if (kind !== 'model') {
        requireThat(
          !timer &&
            kind === (verification ? 'verification-ready' : 'build-ready') &&
            message['id'] === id &&
            message['binding'] === binding,
          'DENIED',
        );
      } else requireThat(!verification, 'DENIED');
      // Older build guests start with a model frame. Both paths share
      // one timer and the same revocation, expiry and shutdown checks.
      timer ??= setInterval(() => {
        try {
          if (!closed && live()) send({ type: 'renew' });
          else close();
        } catch {
          close();
        }
      }, 800);
      return kind === 'model';
    },
    close,
  };
}

export function executionReady(id: string, binding: string, verification: boolean, buildReady: unknown) {
  if (verification) return { type: 'verification-ready', id, binding };
  return buildReady === true ? { type: 'build-ready', id, binding } : undefined;
}

export function guestWatchdog(exit: () => void) {
  const timer = setTimeout(exit, guestTimeoutMs);
  return () => clearTimeout(timer);
}

// A renew can keep the transport alive only within both signed deadlines.
// Reject a late frame even when the interval callback has not run yet.
export function guestLease(ticket: number, spec: number, stop: () => void) {
  const expires = Math.min(ticket, spec);
  let deadline = Math.min(expires, Date.now() + 5000);
  let closed = false;
  const live = () => !closed && Date.now() < deadline;
  function close() {
    closed = true;
    clearInterval(clock);
  }
  const clock = setInterval(() => {
    if (!live()) {
      close();
      stop();
    }
  }, 250);
  return {
    live,
    renew() {
      const now = Date.now();
      requireThat(!closed && now < deadline, 'DENIED');
      deadline = Math.min(expires, now + 5000);
    },
    close,
  };
}

export function restricted(file: string, limit: number) {
  const st = lstatSync(file, { throwIfNoEntry: false });
  requireThat(st, 'UNAVAILABLE');
  requireThat(
    st.isFile() &&
      st.nlink === 1 &&
      st.size <= limit &&
      (process.platform === 'win32' || (st.uid === process.getuid?.() && !(st.mode & 0o077))),
    'DENIED',
  );
  return readFileSync(file);
}
export function pins(directory: string) {
  const secret = restricted(join(directory, 'bridge.key'), 32);
  requireThat(secret.length === 32, 'DENIED');
  const data = restricted(join(directory, 'bridge.json'), 4096);
  const config = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
  const { instance, boot, packageDigest, machine, launcher, program, home, profile } = config;
  requireThat(typeof instance === 'string' && typeof boot === 'string' && /^[0-9a-f-]{36}$/.test(boot));
  for (const hash of [machine, packageDigest, launcher])
    requireThat(typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash));
  const versioned = config['versioned'];
  requireThat(versioned === undefined || (versioned === true && process.platform === 'darwin'), 'DENIED');
  const platform = process.platform === 'darwin' ? 'vz' : 'wsl2';
  requireThat(
    platform === 'vz'
      ? process.arch === 'arm64' && /^[a-z][a-z0-9-]{0,30}$/.test(instance)
      : process.platform === 'win32' && process.arch === 'x64' && /^omnicode-[a-z0-9]{12,32}$/.test(instance),
    'UNAVAILABLE',
  );
  const proof = checksum(Buffer.concat([data, Buffer.from(checksum(secret))]));
  const environment = validate('pd16', { id: instance, platform, state: 'unverified', proof });
  return {
    environment,
    secret,
    instance,
    boot,
    machine,
    launcher,
    program,
    home,
    profile,
    packageDigest,
    versioned,
  };
}

// The transport is private stdio. Nonces are fresh on both sides, counters
// are directional and authenticated. No execution payload precedes peer proof.
// Heartbeats and paged receipts can share one authenticated bridge for a
// long-running build. 32-bit IV space is ample, while this explicit bound
// prevents accidental counter wrap and is well beyond a full day of use.
export const channelCounterLimit = 1_000_000;
export async function channel(input: Readable, output: Writable, key: Buffer, side: 'guest' | 'host') {
  const reader = input[Symbol.asyncIterator]();
  let pending = Buffer.alloc(0);
  async function receive(limit: number) {
    while (true) {
      const end = pending.indexOf(10);
      if (end >= 0) {
        requireThat(end > 0 && end <= limit, 'BUDGET');
        const line = pending.subarray(0, end).toString('ascii');
        pending = pending.subarray(end + 1);
        const value = Buffer.from(line, 'base64');
        requireThat(value.toString('base64') === line, 'DENIED');
        return value;
      }
      requireThat(pending.length <= limit, 'BUDGET');
      const next = await reader.next();
      requireThat(!next.done && Buffer.isBuffer(next.value), 'REVIEW');
      pending = Buffer.concat([pending, next.value]);
    }
  }
  function write(bytes: Buffer) {
    requireThat(!output.destroyed && !output.writableEnded, 'REVIEW');
    output.write(bytes.toString('base64') + '\n');
  }
  requireThat(key.length === 32, 'DENIED');
  const guest = side === 'guest';
  const own = randomBytes(32);
  write(own);
  const theirs = await receive(44);
  requireThat(theirs.length === 32, 'DENIED');
  const prefix = Buffer.concat([
    Buffer.from('omnicode-bridge-v2'),
    ...(guest ? [theirs, own] : [own, theirs]),
  ]);
  const derive = (who: string) => createHmac('sha256', key).update(prefix).update(who).digest();
  const outbound = derive(side),
    inbound = derive(guest ? 'host' : 'guest');
  let tx = 0,
    rx = 0;
  const iv = (counter: number) => {
    requireThat(counter <= channelCounterLimit, 'BUDGET');
    const value = Buffer.alloc(12);
    value.writeUInt32BE(counter, 8);
    return value;
  };
  return {
    send(value: unknown) {
      const data = Buffer.from(JSON.stringify(value));
      requireThat(data.length <= frameLimit, 'BUDGET');
      const cipher = createCipheriv('aes-256-gcm', outbound, iv(++tx));
      write(Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]));
    },
    async read() {
      const frame = await receive(Math.ceil((frameLimit + 16) / 3) * 4);
      requireThat(frame.length > 16 && frame.length <= frameLimit + 16, 'BUDGET');
      const decipher = createDecipheriv('aes-256-gcm', inbound, iv(++rx));
      decipher.setAuthTag(frame.subarray(-16));
      const data = Buffer.concat([decipher.update(frame.subarray(0, -16)), decipher.final()]);
      const record = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
      requireThat(record && typeof record === 'object' && !Array.isArray(record), 'DENIED');
      return record;
    },
  };
}

// Large review receipts travel only on the authenticated inspect connection.
// A partial response is never an instruction to execute again.
type ReceiptWire = Awaited<ReturnType<typeof channel>>;
export const receiptLimit = 256 * 1024 * 1024;
const partSize = 512 * 1024;
const manifestLimit = 256 * 1024 * 1024;

// An execution manifest contains only metadata. Transfer it completely
// before the guest claims the run or asks for any source bytes.
export function sendExecution(
  wire: Pick<ReceiptWire, 'send'>,
  request: { id: string; binding: string; action: 'execute'; [key: string]: unknown },
) {
  const bytes = Buffer.from(JSON.stringify(request));
  requireThat(bytes.length <= manifestLimit, 'BUDGET');
  if (bytes.length <= frameLimit) return wire.send(request);
  sendParts(wire, 'execute-part', request.id, request.binding, bytes);
}
export async function receiveRequest(wire: Pick<ReceiptWire, 'read'>) {
  const first = await wire.read();
  if (first['type'] !== 'execute-part') return first;
  const { id, binding } = first;
  requireThat(typeof id === 'string' && typeof binding === 'string', 'DENIED');
  const request = (await receiveParts(wire, first, 'execute-part', id, binding, manifestLimit)) as Record<
    string,
    unknown
  >;
  requireThat(
    request && request['action'] === 'execute' && request['id'] === id && request['binding'] === binding,
    'DENIED',
  );
  return request;
}

export function sendReceipt(
  wire: Pick<ReceiptWire, 'send'>,
  id: string,
  binding: string,
  result: unknown,
  paged: boolean,
) {
  const bytes = Buffer.from(JSON.stringify(result));
  requireThat(bytes.length <= receiptLimit, 'BUDGET');
  if (!paged || bytes.length <= partSize) {
    wire.send({ type: 'receipt', id, binding, result });
    return;
  }
  sendParts(wire, 'receipt-part', id, binding, bytes);
}
function sendParts(
  wire: Pick<ReceiptWire, 'send'>,
  type: string,
  id: string,
  binding: string,
  bytes: Buffer,
) {
  const digest = checksum(bytes);
  for (let offset = 0; offset < bytes.length; offset += partSize)
    wire.send({
      type,
      id,
      binding,
      offset,
      total: bytes.length,
      digest,
      data: bytes.subarray(offset, offset + partSize).toString('base64'),
    });
}
export async function receiveReceipt(wire: Pick<ReceiptWire, 'read'>, id: string, binding: string) {
  const first = await wire.read();
  requireThat(first['id'] === id && first['binding'] === binding, 'DENIED');
  if (first['type'] === 'receipt') return first['result'];
  return receiveParts(wire, first, 'receipt-part', id, binding, receiptLimit);
}
async function receiveParts(
  wire: Pick<ReceiptWire, 'read'>,
  first: Record<string, unknown>,
  type: string,
  id: string,
  binding: string,
  limit: number,
) {
  const total = first['total'],
    digest = first['digest'];
  requireThat(
    typeof total === 'number' &&
      Number.isSafeInteger(total) &&
      total > 0 &&
      total <= limit &&
      typeof digest === 'string' &&
      /^[a-f0-9]{64}$/.test(digest),
    'DENIED',
  );
  const bytes = Buffer.alloc(total);
  for (let offset = 0; offset < total; offset += partSize) {
    const frame = offset === 0 ? first : await wire.read();
    const encoded = frame?.['data'];
    requireThat(
      frame?.['type'] === type &&
        frame['id'] === id &&
        frame['binding'] === binding &&
        frame['total'] === total &&
        frame['digest'] === digest &&
        frame['offset'] === offset &&
        typeof encoded === 'string',
      'DENIED',
    );
    const part = Buffer.from(encoded, 'base64');
    requireThat(
      part.length === Math.min(partSize, total - offset) && part.toString('base64') === encoded,
      'DENIED',
    );
    part.copy(bytes, offset);
  }
  requireThat(checksum(bytes) === digest, 'DENIED');
  return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes)) as unknown;
}
