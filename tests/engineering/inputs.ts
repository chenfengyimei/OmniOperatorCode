import { bindInputs, type Snapshot } from '@omnioperator/engineering-host/inputs-v1';
import { hash, treeDigest, type Scope } from '@omnioperator/cp-core';
export function offlineModule(scope: Scope) {
  const app: Snapshot = {
    revision: 'source',
    operation: 'read',
    receipt: hash('read'),
    files: [
      ['package.json', '{"dependencies":{"sum":"1.0.0"}}'],
      ['check.cjs', "if(require('sum')(3,2)!==5)process.exit(1);"],
    ],
  };
  const module: Snapshot = {
    revision: '1.0.0',
    operation: 'fetch',
    receipt: hash('fetch'),
    files: [
      ['package.json', '{"name":"sum","version":"1.0.0"}'],
      ['index.js', 'module.exports=(a,b)=>a+b;'],
    ],
  };
  const env = {
    id: 'linux',
    workspace: scope.workspace,
    provider: 'docker',
    image: hash('image'),
    toolchain: hash('node'),
    policy: hash(scope),
    expires: scope.expires,
  };
  const modules = [{ name: 'sum', version: module.revision, digest: treeDigest(module.files) }];
  const plan = {
    manager: 'npm',
    origin: 'offline',
    toolchain: env.toolchain,
    lock: hash(modules),
    allowScripts: false,
  };
  const ports = {
    now: Date.now,
    current: () => hash(scope),
    authorized: () => true,
    verified: (op: string, proof: string, rev: string, d: string) =>
      [app, module].some(
        (s) => s.operation === op && s.receipt === proof && s.revision === rev && treeDigest(s.files) === d,
      ),
  };
  const inputs = bindInputs(scope, ports);
  return {
    app,
    module,
    env,
    plan,
    ports,
    modules,
    mount: (p = plan, s = module) => inputs.mount(app, env, p, modules, 'offline', () => s),
  };
}
