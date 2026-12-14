import { requireThat } from '@omnioperator/product-core';

// Only counts and structured status cross the guest boundary. Never copy the
// requirement, free-text reasons, a checkpoint, a principal or an operation key.
type Explanation = {
  interventions: { kind: string; state: string; depth: number; deadline: number }[];
  handoffs: {
    generation: number;
    checkpoint?: string;
    artifacts: string[];
    operations: string[];
    completed: string[];
    remaining: string[];
    risks: string[];
  }[];
  decisions: { verdict: string; checks: string[]; evidence: string[] }[];
  suggestions: unknown[];
};
export function summarizeCases(task: string, explanation: Explanation, checks?: ReadonlyMap<string, string>) {
  const { interventions, handoffs, decisions, suggestions } = explanation;
  return {
    task,
    cases: interventions.map(({ kind, state, deadline, depth }) => ({
      kind,
      state,
      deadline,
      depth,
      ...(checks?.has(kind) && state === 'resolved' ? { basis: checks.get(kind) } : {}),
    })),
    transfers: handoffs.map((h) => ({
      generation: h.generation,
      checkpoint: !!h.checkpoint,
      artifacts: h.artifacts.length,
      operations: h.operations.length,
      completed: h.completed.length,
      remaining: h.remaining.length,
      risks: h.risks.length,
    })),
    acceptance: decisions.map((d) => ({
      verdict: d.verdict,
      checks: d.checks.length,
      evidence: d.evidence.length,
    })),
    requests: suggestions.length,
  };
}
export type CaseView = ReturnType<typeof summarizeCases>;

function count(n: number) {
  requireThat(Number.isSafeInteger(n) && n >= 0, 'REVIEW');
  return n;
}

export function readCases(item: CaseView) {
  const { cases, transfers, acceptance, requests } = item;
  return {
    cases: cases.map(({ kind, state, depth, deadline, basis }) => {
      requireThat(
        [
          'assist',
          'takeover',
          'integration',
          'review',
          'arbitration',
          'recovery',
          'human',
          'domain',
        ].includes(kind) &&
          [
            'requested',
            'evaluating',
            'approved',
            'assigned',
            'running',
            'verifying',
            'failed',
            'escalated',
            'cancelled',
            'resolved',
            'rejected',
          ].includes(state),
        'REVIEW',
      );
      requireThat(
        basis === undefined ||
          (state === 'resolved' && typeof basis === 'string' && /^[a-f0-9]{64}$/.test(basis)),
        'REVIEW',
      );
      return { kind, state, depth: count(depth), deadline: count(deadline), ...(basis ? { basis } : {}) };
    }),
    transfers: transfers.map((h) => ({
      generation: count(h.generation),
      checkpoint: h.checkpoint === true,
      artifacts: count(h.artifacts),
      operations: count(h.operations),
      completed: count(h.completed),
      remaining: count(h.remaining),
      risks: count(h.risks),
    })),
    acceptance: acceptance.map(({ verdict, checks, evidence }) => {
      requireThat(['accepted', 'blocked', 'rejected'].includes(verdict), 'REVIEW');
      return { verdict, checks: count(checks), evidence: count(evidence) };
    }),
    requests: count(requests),
  };
}
