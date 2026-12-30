import type { ProductProject, ProductUsage } from '@omnioperator/pd-contracts';
import { cleanText } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { type TurnPreview, turnPreview, type WebCommand } from '@omnioperator/wb-contracts';
import { TargetError } from './build-target.js';
import { type Connections, turnTuning } from './connections.js';
import { buildCapacity, prepareBuild, requiredRequests } from './engineering.js';
import { investigation, isInvestigation } from './investigation.js';
import { modelCheck } from './settings.js';
import { availableInput, turnBudget } from './turn-budget.js';

// A non-authorizing estimate. No tasks, credentials, model calls, approvals or program execution.
export function previewTurn(
  db: Journal,
  project: ProductProject,
  directory: string,
  models: Connections,
  usage: ProductUsage,
  b: Extract<WebCommand, { action: 'turnPreview' }>,
) {
  const inspect = isInvestigation(b.text);
  const direct = b.mode === 'work';
  const view: TurnPreview = {
    kind: inspect ? 'inspect' : 'change',
    files: [],
    writable: [],
    required: [],
    covered: [],
    check: 'none',
    tools: 0,
    available: 0,
    requests: inspect ? 1 : 0,
    tokens: 0,
    cost: 0,
    environment: inspect ? 'snapshot' : 'unavailable',
    issue: 'none',
  };
  try {
    cleanText(b.text);
    const model = models.preview(b.binding);
    modelCheck(model);
    const tuning = turnTuning(model, b.binding);
    const read = inspect
      ? investigation(db, project, b.text, direct, availableInput(model, usage, tuning.window), tuning.window)
      : undefined;
    const budget = turnBudget(model, usage, view.kind, read?.consultation, tuning.window);
    view.tokens = budget.tokens;
    view.cost = budget.cost;
    if (read) {
      view.files = read.inspection.files;
      view.required = view.files;
    } else {
      const { spec, groups } = prepareBuild(
        directory,
        project,
        db.get('workspace', 'index') ?? [],
        model,
        db.get('workspace', 'revision') ?? 0,
        db.get('workspace', 'identities') ?? [],
        db.get('workspace', 'chunks') ?? [],
        undefined,
        undefined,
        b.text,
        db.get('workspace', 'delivered-config'),
        direct,
        { journal: db, mainReport: !direct, tuning },
      );
      const { scope, assessment, limits, selected, covered } = buildCapacity(spec, model, spec.base);
      Object.assign(view, {
        files: spec.emptyDiagnostic ? [] : spec.files,
        writable: spec.writable,
        required: scope.required,
        covered,
        check:
          spec.commandOnly === 'command'
            ? 'terminal'
            : selected
              ? 'file'
              : spec.terminal?.port
                ? 'service'
                : spec.terminal
                  ? 'terminal'
                  : 'suite',
        environment: spec.bridge ? 'bridge' : 'container',
        tools: assessment.need.tools,
        requests: requiredRequests(spec, groups.length),
        available: Math.max(limits.tools, assessment.need.tools),
      });
      if (!assessment.fits) view.issue = assessment.issues.includes('coverage') ? 'coverage' : 'budget';
    }
    if (view.issue === 'none' && !budget.fits) view.issue = 'budget';
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    view.issue =
      error instanceof TargetError
        ? error.reason === 'TARGET_AMBIGUOUS'
          ? 'ambiguous'
          : error.reason === 'TARGET_LIMIT' || error.reason === 'MODEL_CONTEXT'
            ? 'limit'
            : error.reason === 'TARGET_EXISTS'
              ? 'exists'
              : 'scope'
        : direct && code === 'SUPER_REQUIRED'
          ? 'superRequired'
          : code === 'CONFLICT'
            ? 'stale'
            : code === 'BUDGET'
              ? 'limit'
              : !view.tokens
                ? 'model'
                : inspect
                  ? 'scope'
                  : 'environment';
  }
  return turnPreview(view);
}
