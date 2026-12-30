// A second local terminal requests a one-use document from the single
// profile writer. Only the requesting process opens the system window.
// Nothing in this directory is served over HTTP.
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { ensure } from './security.js';

const ttl = 8000;
function fresh(created: number) {
  const age = Date.now() - Math.floor(created);
  return age >= 0 && age < ttl;
}
const name = /^([a-f0-9-]{36})\.([a-f0-9-]{36})\.([1-9]\d{0,9})$/;
export const inbox = (root: string, instance: string) => join(root, 'web-requests-' + instance);
export const documentPath = (root: string, id: string) => join(root, 'web-open-' + id + '.html');

export async function requestWindow(root: string, instance: string, project: string, revision: number) {
  const id = randomUUID();
  const marker = [id, project, revision].join('.');
  const dir = inbox(root, instance);
  ensure(name.test(marker) && lstatSync(dir).isDirectory());
  const file = join(dir, marker);
  // An empty, exclusively created marker is the entire request. The
  // writer removes it only after the private document is ready or refused.
  writeFileSync(file, '', { mode: 0o600, flag: 'wx' });
  try {
    for (let i = 0; i < ttl / 50; i++) {
      await wait(50);
      if (!lstatSync(file, { throwIfNoEntry: false })) {
        const path = documentPath(root, id);
        ensure(lstatSync(path, { throwIfNoEntry: false })?.isFile(), 'UNAVAILABLE');
        return path;
      }
    }
    throw Error('UNAVAILABLE');
  } finally {
    rmSync(file, { force: true });
  }
}

export function windowRequests(
  root: string,
  instance: string,
  register: (id: string, revision: number) => Promise<unknown>,
  prepare: (id: string, file: string) => void,
) {
  const dir = inbox(root, instance);
  mkdirSync(dir, { mode: 0o700 });
  let busy = false;
  return {
    async poll() {
      if (busy) return;
      busy = true;
      try {
        const marker = readdirSync(dir).find((item) => name.test(item));
        if (!marker) return;
        const [, id, project, revision] = name.exec(marker) ?? [];
        const file = join(dir, marker);
        try {
          const s = lstatSync(file, { bigint: true });
          ensure(id && project && s.isFile() && s.size === 0n && s.nlink === 1n);
          const created = Number(s.mtimeMs);
          const verify = () => {
            const current = lstatSync(file, { bigint: true });
            ensure(
              current.isFile() &&
                current.nlink === 1n &&
                current.size === 0n &&
                current.dev === s.dev &&
                current.ino === s.ino &&
                current.birthtimeNs === s.birthtimeNs &&
                current.mtimeNs === s.mtimeNs &&
                fresh(created),
            );
          };
          // The filesystem and the process clock can differ by a timer
          // tick. Wait for the original timestamp, never accept a future
          // marker or restart its eight-second validity interval.
          const ahead = created - Date.now();
          if (ahead > 0) {
            ensure(ahead <= 32);
            await wait(ahead + 16);
            verify();
          } else ensure(fresh(created));
          await register(project, Number(revision));
          verify();
          prepare(project, documentPath(root, id));
        } finally {
          rmSync(file, { force: true });
        }
      } finally {
        busy = false;
      }
    },
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}
