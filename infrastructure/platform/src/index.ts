import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import * as P from '@omnioperator/protocols';

export class SystemClock implements P.Clock {
  #wall = 0;
  #mono = 0;
  #trusted = true;
  sample() {
    const wallMs = Date.now(),
      monoMs = Number(process.hrtime.bigint() / 1000000n);
    this.#trusted &&= wallMs >= this.#wall && monoMs >= this.#mono;
    this.#wall = wallMs;
    this.#mono = monoMs;
    return { wallMs, monoMs, trusted: this.#trusted };
  }
  async waitUntil(end: number, signal: P.Signal): P.Reply<void> {
    if (!P.validate('Nat', end).ok) return P.fail('INVALID');
    while (!signal.aborted) {
      const remaining = end - this.sample().monoMs;
      if (remaining <= 0 || !this.#trusted) return P.ok(undefined);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(
          () => {
            detach();
            resolve();
          },
          Math.min(remaining, 2147483647),
        );
        const detach = signal.onCancel(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return P.fail('CANCELLED');
  }
}
export const systemIds: P.IdSource = {
  newId() {
    try {
      return P.ok(randomBytes(16).toString('hex'));
    } catch {
      return P.fail('UNAVAILABLE');
    }
  },
};
class Local {
  toJSON(): never {
    throw new Error('private path');
  }
}
export class LocalPaths implements P.PathPolicy {
  #roots = new WeakMap<P.RootHandle, { base: string; dev: bigint; ino: bigint }>();
  #paths = new WeakMap<P.PathHandle, string>();
  open(path: string): P.Result<P.RootHandle> {
    try {
      if (!isAbsolute(path)) return P.fail('INVALID');
      const base = realpathSync.native(path),
        stat = statSync(base, { bigint: true });
      if (!stat.isDirectory()) return P.fail('INVALID');
      const id = Object.freeze(new Local()) as unknown as P.RootHandle;
      this.#roots.set(id, { base, dev: stat.dev, ino: stat.ino });
      return P.ok(id);
    } catch {
      return P.fail('UNAVAILABLE');
    }
  }
  resolveLocal(root: P.RootHandle, segments: readonly string[]): P.Result<P.PathHandle> {
    const anchor = this.#roots.get(root);
    if (!anchor) return P.fail('DENIED');
    const parts = P.pathSegments(segments);
    if (!parts.ok) return parts;
    try {
      const current = lstatSync(anchor.base, { bigint: true });
      if (current.dev !== anchor.dev || current.ino !== anchor.ino || !current.isDirectory())
        return P.fail('DENIED');
      let path = anchor.base;
      for (const [index, part] of parts.value.entries()) {
        path = join(path, part);
        if (index === parts.value.length - 1 && !existsSync(path)) {
          try {
            lstatSync(path);
            return P.fail('DENIED');
          } catch (e) {
            if (!(e instanceof Error && 'code' in e && e.code === 'ENOENT')) throw e;
          }
        } else {
          const stat = lstatSync(path);
          if (
            stat.isSymbolicLink() ||
            (index < parts.value.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
          )
            return P.fail('DENIED');
        }
      }
      const rel = relative(anchor.base, path);
      if (!rel || isAbsolute(rel) || rel.startsWith('..' + sep)) return P.fail('DENIED');
      const ref = Object.freeze(new Local()) as unknown as P.PathHandle;
      this.#paths.set(ref, path);
      return P.ok(ref);
    } catch {
      return P.fail('UNAVAILABLE');
    }
  }
  path(handle: P.PathHandle): P.Result<string> {
    const value = this.#paths.get(handle);
    return value ? P.ok(value) : P.fail('DENIED');
  }
}
export const runtime: P.RuntimeProbe = {
  async probe() {
    return P.fail('UNAVAILABLE');
  },
  async openLocal() {
    return P.fail('UNAVAILABLE');
  },
};
export const platformInfo = () =>
  P.validate('PlatformInfo', {
    os: process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macOS' : process.platform,
    arch: process.arch,
    processProbe: false,
    ipc: false,
  });
export const residentBytes = () => process.memoryUsage.rss();
