import {
  type ProductRun,
  type ProductProject,
  type ModelSettings,
  type ProductApproval,
  validate,
} from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { toolTrace, type ToolTrace } from '@omnioperator/wb-contracts';
import type { Plan } from './engineering.js';
import { mcpKind } from './environment.js';
import { terminalStatus } from './terminal.js';
import { proofSnapshot, verification, type Recheck } from './verification.js';

function originalScope(
  db: Journal,
  run: ProductRun,
  p: ProductProject,
): Pick<ToolTrace, 'approval' | 'scope'> {
  const id = run.id;
  const setting = db.get<ModelSettings>('settings', 'model');
  const d = db.get<{ prompt: string; model: string; endpoint: string; spec?: Plan['spec'] }>(
    'disclosure',
    id,
  );
  const stored = db.get<ProductApproval>('approval', id);
  const unavailable = { approval: 'unavailable', scope: null } as const;
  if (!stored || !d?.spec || !setting) return unavailable;
  const a = validate('pd12', stored);
  if (
    a.id !== id ||
    a.run !== id ||
    a.project !== p.id ||
    a.action !== 'execute' ||
    setting.project !== p.id ||
    setting.revision !== db.need<{ model: number }>('binding', id).model ||
    d.model !== setting.model ||
    d.endpoint !== setting.endpoint ||
    d.spec.project !== p.id ||
    a.digest !== digest([id, run.session, d.prompt, setting, p.revision, d.spec])
  )
    return unavailable;
  const { extras, extensions } = d.spec;
  return {
    approval: a.state === 'pending' && a.expires <= db.now() ? 'expired' : a.state,
    scope: {
      skill: extras.includes('skill'),
      mcp: extras.includes('mcp_query') ? mcpKind(extensions) : 'none',
      language: extras.includes('symbols'),
    },
  };
}

// An operation may have been submitted without leaving a verifiable receipt.
// Match the original operation set, never pair by array position or latest job.
function complete(db: Journal, id: string, keys: string[], trust: number) {
  if (!keys.length || new Set(keys).size !== keys.length || !db.get('execution-evidence', id)) return false;
  try {
    let negative = false;
    // A recorded recheck links both sets of receipts. Don't advertise either
    // as complete when a torn write or lost seal invalidates the pair.
    const origin = db.get<Recheck>('recheck', id)?.run;
    if (origin) {
      const v = verification(db, origin, trust);
      if (v?.job !== id) return false;
      negative = v.state === 'failed' && v.test?.status === 'failed';
      if (!negative && v.state !== 'passed') return false;
    } else verification(db, id, trust);
    const proofs = proofSnapshot(db, id, negative).facts.proofs;
    const observed = new Set(proofs.map((e) => e.operation));
    return (
      keys.length === proofs.length &&
      observed.size === keys.length &&
      keys.every((k) => typeof k === 'string' && k.length > 0 && observed.has(k))
    );
  } catch {
    // Missing / incoherent records cannot attest to completion. Do not probe the backend.
    return false;
  }
}

export function traceView(db: Journal, run: ProductRun, p: ProductProject): ToolTrace {
  const id = run.id;
  const keys = db
    .list<{ id: string; operation: string }>('operation')
    .filter((o) => o.id === id)
    .map((o) => o.operation);
  requireThat(keys.length <= 64, 'BUDGET');
  const paired = complete(db, id, keys, p.revision);
  let terminal: ToolTrace['terminal'] = null;
  if (db.get('terminal', id)) {
    const view = terminalStatus(db, id, p.revision);
    requireThat('lease' in view && view.lease.project === p.id && view.lease.operation === id, 'DENIED');
    const verified = paired && view.verified;
    terminal = {
      generation: view.lease.generation,
      expires: view.lease.expires,
      verified,
      service: !view.service
        ? 'none'
        : verified
          ? 'stopped'
          : view.service.state === 'pending'
            ? 'pending'
            : 'review',
      output: 'digest-only',
    };
  }
  return toolTrace({
    run: id,
    ...originalScope(db, run, p),
    terminal,
    operations: keys.map((_, i) => ({ ordinal: i + 1, result: paired, stop: paired })),
  });
}
