import { validate, type Environment, type PackagePlan } from '@omnioperator/cp-contracts';
import {
  authenticatePackage,
  bindScope,
  hash,
  must,
  pathOf,
  treeDigest,
  type Scope,
  type FileEntry,
} from '@omnioperator/cp-core';

export interface Snapshot {
  readonly revision: string;
  readonly files: readonly FileEntry[];
  readonly operation: string;
  readonly receipt: string;
}
export interface LockedModule {
  name: string;
  version: string;
  digest: string;
}
export interface InputAuthority {
  current(): string;
  now(): number;
  authorized(inputDigest: string): boolean;
  verified(operation: string, receipt: string, revision: string, digest: string): boolean;
}
/** Consume the projection of a trusted snapshot operation. No host directory or raw archive is opened. */
export function bindInputs(raw: Scope, ports: InputAuthority) {
  const scope = structuredClone(raw);
  const guard = bindScope(
    scope,
    () => ports.now(),
    () => ports.current(),
  );
  const allow = (tool: string, paths: string[], inputDigest: string) => {
    const r = guard.authorize({ mode: 'read', tool, paths, inputDigest });
    must(ports.authorized(r.digest), 'DENIED');
  };
  function project(raw: Snapshot) {
    const s = structuredClone(raw),
      digest = treeDigest(s.files);
    must(
      s.revision && s.operation && s.receipt && ports.verified(s.operation, s.receipt, s.revision, digest),
      'UNVERIFIED',
    );
    allow(
      'read',
      s.files.map((v) => v[0]),
      hash([s.operation, s.receipt, s.revision, digest]),
    );
    return { entries: s.files.slice(), digest };
  }
  function mount(
    source: Snapshot,
    env: Environment,
    raw: PackagePlan,
    lock: LockedModule[],
    origin: string,
    resolve: (m: LockedModule) => Snapshot,
  ) {
    const base = project(source),
      e = validate('cp04', env);
    must(e.workspace === scope.workspace && e.expires > ports.now() && e.policy === hash(scope), 'STALE');
    const modules = structuredClone(lock);
    must(
      modules.length > 0 &&
        modules.length <= 32 &&
        new Set(modules.map((m) => m.name)).size === modules.length,
    );
    const approved = authenticatePackage(raw, hash(modules), e, [origin], () => false);
    must(approved.plan.manager === 'npm' && !approved.plan.allowScripts);
    const files = base.entries;
    must(files.every(([p]) => !/(^|\/)node_modules(\/|$)/i.test(p)));
    const manifest = new Map(files).get('package.json');
    must(manifest);
    const deps = JSON.parse(manifest).dependencies;
    must(
      deps && typeof deps === 'object' && !Array.isArray(deps) && Object.keys(deps).length === modules.length,
    );
    for (const m of modules) {
      must(
        /^[a-z][a-z0-9_-]{0,63}$/.test(m.name) &&
          /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/.test(m.version),
      );
      must(Object.hasOwn(deps, m.name) && deps[m.name] === m.version);
      const prefix = 'node_modules/' + m.name + '/';
      const stamp = hash([base.digest, approved.digest, m]);
      allow('dependencies', [prefix + 'package.json'], stamp);
      const s = structuredClone(resolve({ ...m }));
      must(
        s.revision === m.version &&
          treeDigest(s.files) === m.digest &&
          ports.verified(s.operation, s.receipt, s.revision, m.digest),
        'UNVERIFIED',
      );
      const pkg = new Map(s.files).get('package.json');
      must(pkg);
      const info = JSON.parse(pkg);
      must(
        info.name === m.name &&
          info.version === m.version &&
          !info.scripts &&
          !info.bin &&
          !info.dependencies &&
          !info.optionalDependencies &&
          !info.peerDependencies,
      );
      const paths = s.files.map(([p]) => {
        must(!/(^|\/)node_modules(\/|$)/i.test(p) && /\.(?:[cm]?js|json)$/.test(p));
        return pathOf(prefix + p);
      });
      allow('dependencies', paths, stamp);
      for (const [p, content] of s.files) files.push([prefix + p, content]);
    }
    const digest = treeDigest(files);
    must(e.expires > ports.now(), 'STALE');
    allow(
      'read',
      files.map(([p]) => p),
      hash([e.image, e.toolchain, approved.digest, digest]),
    );
    return { entries: files, digest, lock: approved.plan.lock, environment: e.id };
  }
  return Object.freeze({ project, mount });
}
