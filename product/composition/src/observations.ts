import {
  type ProductApproval,
  type ProductProject,
  type ProductRun,
  validate,
} from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { approvalDigest } from './turn-approval.js';
import { type ToolTrace, toolTrace } from '@omnioperator/wb-contracts';
import { runModel } from './connections.js';
import type { Plan } from './engineering.js';
import { mcpKind } from './environment.js';
import { executionObservation } from './terminal.js';

function originalScope(
  db: Journal,
  run: ProductRun,
  p: ProductProject,
): Pick<ToolTrace, 'approval' | 'scope'> {
  const id = run.id;
  const setting = runModel(db, id);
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
    a.digest !== approvalDigest(run, d.prompt, setting, p.revision, d.spec)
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

export function traceView(db: Journal, run: ProductRun, p: ProductProject): ToolTrace {
  const id = run.id;
  const { count, paired, terminal: view } = executionObservation(db, run, p.revision);
  requireThat(count <= 64, 'BUDGET');
  let terminal: ToolTrace['terminal'] = null;
  if (view) {
    const { verified } = view;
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
    operations: Array.from({ length: count }, (_, i) => ({ ordinal: i + 1, result: paired, stop: paired })),
  });
}
