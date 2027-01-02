import { join } from 'node:path';
import { validate as command } from '@omnioperator/cp-contracts';
import { pathOf } from '@omnioperator/cp-core';
import { validate as checkRecord } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import type { ModelBinding as ModelSettings } from '@omnioperator/wb-contracts';
import {
  extendedCandidateFileLimit,
  extendedCandidateLimits,
  type Readiness,
  readiness,
} from '@omnioperator/wb-contracts';
import { type AgentExecutionKind, executionKind, supportsLanguageService } from './agent-capabilities.js';
import { checkSuite, fixedSuite, starterContent } from './build-files.js';
import type { DiagnosticShell } from './diagnostics.js';
import { checksum, pins, restricted } from './link.js';
import { httpsSettings } from './mcp.js';
import { registeredEngine } from './profile.js';
import { terminalSuite } from './terminal.js';
import { admissionMarginMs } from './turn-approval.js';

// Shared declaration checks. Never open the bridge credentials or resolve,
// probe, execute or connect to a declared service from a Web observation.
export function mcpKind(extensions: ReadonlyArray<{ kind: string }>) {
  const kind = extensions.find((e) => e.kind !== 'skill')?.kind;
  return kind === 'https' || kind === 'stdio' ? kind : ('none' as const);
}
export function extensionFiles(e: { kind: string; id: string }) {
  const names =
    e.kind !== 'skill'
      ? ['services/' + e.id + '.mjs']
      : ['skills/' + e.id + '/SKILL.json', 'skills/' + e.id + '/SKILL.md'];
  return names;
}
// Only declarations created by the workbench may be replaced by its form.
// A first-file declaration never accepts a custom suite or a preselected path.
const bindingFields = [
  'project',
  'managed',
  'trust',
  'index',
  'engine',
  'bridge',
  'image',
  'executableDigest',
  'expires',
  'duration',
  'disclose',
  'provider',
  'model',
];
// A declaration contains one entry for every approved source file. Keep a
// generous host-side envelope so a real multi-file project does not fail just
// because its manifest is larger than the old 8 KiB transport hint.
// The declaration contains two path lists and their authenticated metadata.
// Keep a separate envelope allowance so a large candidate is not rejected
// before its file-byte budget is considered. The cap remains below the full
// candidate payload and is large enough for the maximum supported path list.
export const environmentLimit = Math.min(512 * 1024 * 1024, extendedCandidateLimits.bytes);
const creationFields = new Set([...bindingFields, 'starter']);
const indexedFields = new Set([...bindingFields, 'files', 'writable', 'checkFile', 'suite']);
export function managedDeclaration(cfg: Record<string, unknown>) {
  const allowed = cfg['starter'] === 'single-v1' ? creationFields : indexedFields;
  return cfg['managed'] === 'wb-1' && Object.keys(cfg).every((key) => allowed.has(key));
}
export function declaration(directory: string, projectId: string, target?: string) {
  const raw = restricted(join(directory, 'environment.json'), environmentLimit);
  return parseDeclaration(raw, projectId, target);
}
export function parseDeclaration(raw: Buffer, projectId: string, target = 'index.js') {
  const cfg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
  requireThat(cfg && typeof cfg === 'object' && !Array.isArray(cfg));
  const { image, executableDigest, project, expires } = cfg;
  const duration = cfg['duration'];
  requireThat(
    duration === undefined ||
      duration === 'hour' ||
      duration === 'day' ||
      duration === 'week' ||
      (duration === 'hourTask' && managedDeclaration(cfg)),
    'DENIED',
  );
  const starter = cfg['starter'] === 'single-v1';
  if (starter) {
    requireThat(managedDeclaration(cfg), 'DENIED');
    starterContent(target);
  } else requireThat(cfg['starter'] === undefined, 'DENIED');
  const files = starter ? [target] : cfg['files'];
  const writable = starter ? [target] : cfg['writable'];
  requireThat(
    typeof image === 'string' &&
      /^sha256:[0-9a-f]{64}$/.test(image) &&
      typeof executableDigest === 'string' &&
      /^[0-9a-f]{64}$/.test(executableDigest),
  );
  requireThat(
    project === projectId && typeof expires === 'number' && Number.isSafeInteger(expires),
    'DENIED',
  );
  const names = new Set(Array.isArray(files) ? files : []);
  requireThat(
    Array.isArray(files) &&
      files.length > 0 &&
      files.length <= extendedCandidateFileLimit &&
      Array.isArray(writable) &&
      writable.length > 0 &&
      writable.every((f) => names.has(f)) &&
      names.size === files.length,
  );
  requireThat(cfg['language'] === undefined || cfg['language'] === 'clangd', 'DENIED');
  const term = cfg['terminal'] === undefined ? undefined : terminalSuite(cfg['terminal'], files);
  requireThat(!term || cfg['suite'] === undefined, 'CONFLICT');
  const catalog = cfg['catalog'];

  const inputs: string[] = files.map((f: unknown) => {
    requireThat(typeof f === 'string' && pathOf(f) === f);
    return f;
  });
  const catalogRows = Array.isArray(catalog) ? catalog.map((s) => command('cp20', s)) : [];
  if (catalog !== undefined)
    requireThat(catalogRows.length > 0 && !term && cfg['suite'] === undefined, 'CONFLICT');
  const explicit = starter
    ? checkSuite(target, true)
    : (term?.suite ?? (catalog === undefined ? fixedSuite(cfg['suite']) : undefined));
  const ext = cfg['extensions'] ?? [];
  requireThat(Array.isArray(ext) && ext.length <= 2);
  const extensions = ext.map((item) => checkRecord('pd22', item));
  requireThat(new Set(extensions.map((e) => e.kind)).size === extensions.length, 'CONFLICT');
  const endpoints = extensions.filter((e) => e.kind !== 'skill');
  requireThat(
    endpoints.length <= 1 && (endpoints[0]?.kind === 'https') === (cfg['https'] !== undefined),
    'DENIED',
  );
  const https = endpoints[0]?.kind === 'https' ? httpsSettings(cfg['https']) : undefined;

  for (const e of extensions) {
    requireThat(e.project === projectId && e.enabled && /^[a-z0-9_-]{1,63}$/.test(e.id), 'DENIED');
    requireThat(
      extensionFiles(e).every((name) => inputs.includes(name) && !writable.includes(name)),
      'DENIED',
    );
    if (e.kind === 'skill') requireThat(inputs.filter((f) => f.startsWith('skills/')).length === 2, 'DENIED');
  }
  return {
    cfg,
    starter,
    raw,
    image,
    executableDigest,
    files: inputs,
    writable: writable as string[],
    project,
    expires,
    duration,
    term,
    catalogRows,
    explicit,
    extensions,
    https,
  };
}
type Declaration = ReturnType<typeof declaration>;
export function matchesIndex(d: Declaration, index: number, delivered?: string) {
  return d.cfg['index'] === index || (!d.starter && delivered === checksum(d.raw));
}
export type DefaultBuild = { hash: string; engine: string; fromStarter?: boolean };

// An explicit terminal grant belongs to this one manual declaration. It
// does not opt the project back into automatic selection or renewal.
export function manualTerminal(db: Journal | undefined, raw: Buffer, engine: string) {
  const grant = db?.get<DefaultBuild>('settings', 'manual-terminal');
  return !!grant && grant.engine === engine && grant.hash === checksum(raw);
}

// Bind kind, identity and ownership to one reading of the registration.
// A Windows host can also have an explicitly registered Linux bridge.
function boundEngine(directory: string, d: Declaration, trust: number) {
  if (d.cfg['managed'] !== 'wb-1') return;
  const engine = registeredEngine(directory);
  requireThat(
    engine &&
      d.cfg['trust'] === trust &&
      engine.stamp === d.cfg['engine'] &&
      engine.image === d.image &&
      engine.executableDigest === d.executableDigest,
    'DENIED',
  );
  return engine;
}
export function developmentEngine(directory: string, d: Declaration, trust: number, db?: Journal) {
  const engine = boundEngine(directory, d, trust);
  const prior = engine && db?.get<DefaultBuild>('settings', 'default-build');
  const automatic = !!(
    engine &&
    prior &&
    managedDeclaration(d.cfg) &&
    prior.hash === checksum(d.raw) &&
    prior.engine === engine.installation
  );
  const diagnostic: DiagnosticShell = engine?.kind === 'windows-powershell-v1' ? 'powershell-v1' : 'bash-v1';
  const terminal =
    automatic || !!(engine && managedDeclaration(d.cfg) && manualTerminal(db, d.raw, engine.stamp));
  // Readiness only authenticates the non-secret registration and checks
  // that this declaration identifies a bridge. projectPins verifies the
  // original credential binding separately at execution admission.
  const bridge = d.cfg['bridge'];
  if (engine && bridge !== undefined)
    requireThat(typeof bridge === 'string' && /^[a-f0-9]{64}$/.test(bridge), 'DENIED');
  const execution = executionKind(process.platform, engine, bridge !== undefined);
  // External declarations are resolved at admission only. Observations
  // must never load a project-local bridge secret.
  if (engine) requireThat(execution !== 'unavailable', 'DENIED');
  const eligible =
    terminal &&
    execution !== 'unavailable' &&
    !d.term &&
    !d.extensions.length &&
    d.cfg['language'] !== 'clangd' &&
    !d.cfg['independentReview'];
  return {
    automatic,
    diagnostic,
    terminal: eligible,
    execution,
  };
}
export function projectPins(directory: string, d: Declaration, trust: number) {
  const cfg = pins(boundEngine(directory, d, trust)?.path ?? directory);
  requireThat(d.cfg['managed'] !== 'wb-1' || d.cfg['bridge'] === cfg.environment.proof, 'DENIED');
  return cfg;
}
export function validForModel({ cfg, extensions }: Declaration, model: ModelSettings) {
  const remote =
    model.provider === 'go'
      ? cfg['disclose'] === 'go'
      : model.provider !== 'local' && cfg['disclose'] === 'remote' && cfg['provider'] === model.provider;
  return (
    model.provider === 'local' ||
    (remote &&
      cfg['model'] === model.model &&
      !cfg['inventoryDigest'] &&
      extensions.length === 0 &&
      cfg['language'] !== 'clangd')
  );
}
export function validity(expires: number, now: number) {
  if (expires <= now) return 'expired';
  return expires <= now + admissionMarginMs ? 'expiring' : 'declared';
}
// Only readiness crosses WB. The optional shell hint stays inside the
// product host and does not grant a tool or connect to a bridge.
export type EnvironmentSnapshot = {
  view: Readiness;
  diagnostic?: DiagnosticShell;
  execution?: AgentExecutionKind;
};
export function environmentSnapshot(
  directory: string,
  project: string,
  model: ModelSettings | undefined,
  now: number,
  trust?: number,
  index?: number,
  delivered?: string,
  db?: Journal,
): EnvironmentSnapshot {
  let d: Declaration;
  let diagnostic: DiagnosticShell | undefined;
  let execution: AgentExecutionKind | undefined;
  try {
    d = declaration(directory, project);
    if (d.cfg['managed'] === 'wb-1') {
      requireThat(trust && index && matchesIndex(d, index, delivered), 'DENIED');
      const engine = developmentEngine(directory, d, trust, db);
      if (engine.terminal) diagnostic = engine.diagnostic;
      execution = engine.execution;
    }
  } catch (e) {
    return {
      view: readiness({ state: e instanceof Error && e.message === 'UNAVAILABLE' ? 'absent' : 'invalid' }),
    };
  }
  const state = validity(d.expires, now);
  if (state !== 'declared') return { view: readiness({ state }) };
  const view = readiness({
    state,
    expires: d.expires,
    model: !model
      ? 'missing'
      : model.project === project && validForModel(d, model)
        ? 'matched'
        : 'incompatible',
    suite: d.term ? (d.term.binding.port ? 'service' : 'terminal') : d.explicit ? 'fixed' : 'catalog',
    files: d.files.length,
    writable: new Set(d.writable).size,
    skill: d.extensions.some((e) => e.kind === 'skill'),
    mcp: mcpKind(d.extensions),
    // Keep legacy external declarations visible in readiness. Managed native
    // Windows declarations are corrected to the actual guest capability.
    language: d.cfg['language'] === 'clangd' && (!execution || supportsLanguageService(execution)),
  });
  return { view, ...(diagnostic && { diagnostic }), ...(execution && { execution }) };
}
export function environmentView(...args: Parameters<typeof environmentSnapshot>) {
  return environmentSnapshot(...args).view;
}
