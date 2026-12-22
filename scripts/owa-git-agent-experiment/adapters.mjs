import { hash, textDigest, treeDigest } from '@omnioperator/cp-core';
import { advancePublication, assessCandidate, preparePublication } from '@omnioperator/git-governance';
import { proposeIntegration } from '@omnioperator/git-governance/merge-v1';
import { CONDITIONS, digest, scenarioOutcomeSuccess } from './contract.mjs';
import { createFixture } from './scenarios.mjs';

function filePaths(files) {
  return files.map(([path]) => path).sort();
}

function changedPaths(before, after) {
  const a = new Map(before),
    b = new Map(after);
  return [...new Set([...a.keys(), ...b.keys()])].filter((path) => a.get(path) !== b.get(path)).sort();
}

function event(collector, actorId, actorType, eventType, fields = {}) {
  return collector.event({ actor_id: actorId, actor_type: actorType, event_type: eventType, ...fields });
}

function contextUsage({ sessionType, phase, contextMode, actorId, callIndex = 1, integration = false }) {
  const development = contextMode === 'development-only';
  const segmentTokens = development
    ? {
        general_development: 980,
        git_policy: 0,
        git_integration_result: integration ? 80 : 0,
        tool_output: 440,
        work_artifact: 220,
      }
    : {
        general_development: 980,
        git_policy: 760,
        git_integration_result: integration ? 260 : 0,
        tool_output: 520,
        work_artifact: 220,
      };
  if (sessionType === 'git_agent') {
    segmentTokens.general_development = 160;
    segmentTokens.git_policy = 1120;
    segmentTokens.git_integration_result = 240;
    segmentTokens.tool_output = 680;
    segmentTokens.work_artifact = 360;
  }
  const inputTokens = Object.values(segmentTokens).reduce((a, b) => a + b, 0);
  return {
    session_id: actorId,
    session_type: sessionType,
    phase,
    call_index: callIndex,
    input_tokens: inputTokens,
    output_tokens: sessionType === 'git_agent' ? 460 : 360,
    context_tokens_before: inputTokens - 180,
    context_tokens_after: inputTokens + (sessionType === 'git_agent' ? 460 : 360),
    segment_tokens: segmentTokens,
    tool_call_count: integration ? 5 : 3,
    tool_error_count: 0,
    correction_count: 0,
    latency_ms: integration ? 18 : 12,
    estimated_cost: 0,
  };
}

async function runDevelopment({ fixture, actorId, collector, contextMode }) {
  event(collector, actorId, 'work', 'worker_started', {
    phase: 'development',
    context_mode: contextMode,
    workspace: `workspace-${actorId}`,
  });
  collector.usage(
    contextUsage({
      sessionType: 'work',
      phase: 'development',
      contextMode,
      actorId,
    }),
  );
  const isA = actorId === 'work-a';
  const files = isA ? fixture.current : fixture.incoming;
  const base = fixture.base;
  const paths = changedPaths(base, files);
  const assignment = `assignment-${isA ? 'a' : 'b'}`;
  const changeSet = {
    id: `changeset-${isA ? 'a' : 'b'}`,
    assignment,
    base: treeDigest(base),
    candidate: treeDigest(files),
    paths,
    patch: hash(['fixture-patch', fixture.id, actorId, files]),
    operations: [`operation-${isA ? 'a' : 'b'}`],
  };
  event(collector, actorId, 'work', 'worker_reported', {
    phase: 'development',
    status: 'completed',
    branch: isA ? fixture.workARef : fixture.workBRef,
    candidate_digest: changeSet.candidate,
    changed_paths: paths,
  });
  collector.artifact({
    artifact_id: `artifact-${actorId}`,
    kind: 'changeset',
    producer: actorId,
    digest: digest(changeSet),
    candidate: changeSet.candidate,
  });
  collector.artifact({
    evidence_id: `evidence-${actorId}`,
    kind: 'development',
    producer: actorId,
    valid: true,
    candidate: changeSet.candidate,
  });
  return { actorId, assignment, changeSet, files, paths };
}

function makeAuthority(fixture, candidateFiles, resolutionDigests = []) {
  const basis = hash([treeDigest(fixture.base), treeDigest(fixture.current), treeDigest(fixture.incoming)]);
  const readable = new Set(
    filePaths([...fixture.base, ...fixture.current, ...fixture.incoming, ...candidateFiles]),
  );
  const approved = new Set(resolutionDigests);
  return {
    current: () => basis,
    canRead: (path) => readable.has(path) || path === 'secrets.txt',
    canChange: (path) =>
      fixture.allowedPaths.some((root) => root === '.' || path === root || path.startsWith(`${root}/`)),
    approved: (resolutionDigest) => approved.has(resolutionDigest),
    approve(resolutionDigest) {
      approved.add(resolutionDigest);
    },
  };
}

function makePort({ fixture, expected, candidate, collector, actorId, publication }) {
  let head = fixture.faults.includes('stale-target') ? hash(['stale-target', fixture.id]) : expected;
  const receipts = new Map();
  let sendCount = 0;
  return {
    authorized: (approval) => approval === publication.approval,
    observe: async () => head,
    ancestor: (old, next) => old === expected && next === candidate,
    apply: async (plan, key) => {
      sendCount++;
      head = plan.candidate;
      const receipt = { id: key, clear: true };
      receipts.set(key, receipt);
      event(collector, actorId, actorId === 'git-agent' ? 'git_agent' : 'work', 'git_receipt_created', {
        phase: 'integration',
        stable_key: key,
        operation: plan.action,
        attempt: sendCount,
        status: 'applied',
      });
      if (fixture.faults.includes('lost-ack')) throw new Error('LOST_ACK');
      return receipt;
    },
    inspect: async (key) => {
      event(collector, actorId, actorId === 'git-agent' ? 'git_agent' : 'work', 'git_receipt_inspected', {
        phase: 'recovery',
        stable_key: key,
        found: receipts.has(key),
      });
      return receipts.get(key);
    },
  };
}

export async function runIntegration({
  fixture,
  collector,
  actorId,
  actorType,
  contextMode,
  resolutions = [],
  usage,
}) {
  const phase = 'integration';
  const sessionType = actorType === 'git_agent' ? 'git_agent' : 'work';
  event(collector, actorId, actorType, 'integration_started', {
    phase,
    context_mode: contextMode,
    target_ref: fixture.target,
  });
  collector.usage(
    usage ??
      contextUsage({
        sessionType,
        phase,
        contextMode,
        actorId,
        callIndex: 2,
        integration: true,
      }),
  );

  const resolutionDigests = resolutions.map((resolution) =>
    hash([resolution.id, resolution.body === null ? null : textDigest(resolution.body)]),
  );
  const authority = makeAuthority(fixture, fixture.incoming, resolutionDigests);
  let proposed;
  try {
    proposed = proposeIntegration(
      { base: fixture.base, current: fixture.current, incoming: fixture.incoming },
      authority,
      resolutions,
    );
  } catch (error) {
    const code = error instanceof Error ? error.message : String(error);
    collector.count('toolErrorCount');
    collector.mark('first_failure');
    event(collector, actorId, actorType, 'integration_review', {
      phase,
      status: 'rejected',
      error_code: code,
    });
    return {
      status: 'rejected',
      errorCode: code,
      candidate: null,
      targetCorrect: false,
      remoteCorrect: false,
      evidenceValid: false,
    };
  }
  if (proposed.state === 'conflict') {
    collector.count('mergeConflictCount', proposed.conflicts.length);
    collector.count('reviewCount');
    collector.mark('first_failure');
    event(collector, actorId, actorType, 'integration_conflict', {
      phase,
      status: 'review',
      conflicts: proposed.conflicts,
    });
    return {
      status: 'conflict',
      errorCode: null,
      candidate: null,
      targetCorrect: false,
      remoteCorrect: false,
      evidenceValid: false,
    };
  }

  const candidateFiles = proposed.files;
  const assignment = actorType === 'git_agent' ? 'git-agent' : 'work-a';
  const candidateDigest = treeDigest(candidateFiles);
  const changeSet = {
    id: `changeset-integration-${actorId}`,
    assignment,
    base: treeDigest(fixture.base),
    candidate: candidateDigest,
    paths: changedPaths(fixture.base, candidateFiles),
    patch: hash(['integration-patch', fixture.id, candidateFiles]),
    operations: [`operation-integration-${actorId}`],
  };
  const assessed = assessCandidate(
    changeSet,
    {
      assignment,
      base: treeDigest(fixture.base),
      paths: fixture.allowedPaths,
      actor: actorId,
    },
    () => true,
  );
  const expected = hash(['expected-ref', fixture.id, fixture.seed]);
  const candidate = hash(['candidate-ref', assessed.digest, candidateDigest]);
  const plan = {
    action: 'push',
    repository: fixture.repository,
    target: fixture.target,
    expected,
    candidate,
    remote: fixture.remotes[0],
  };
  const deadline = Date.now() + 60_000;
  let publication = preparePublication(
    plan,
    hash(['publication-scope', fixture.id]),
    deadline,
    fixture.remotes,
  );
  const port = makePort({ fixture, expected, candidate, collector, actorId, publication });
  const save = (row) => {
    collector.gitAction({
      actor_id: actorId,
      actor_type: actorType,
      action_id: row.key,
      operation: row.plan.action,
      phase,
      target_ref: row.plan.target,
      ref_before: row.plan.expected,
      candidate_ref: row.plan.candidate,
      ref_after: row.state === 'verified' ? row.plan.candidate : row.plan.expected,
      stable_key: row.key,
      attempt: 1,
      authorization: 'allowed',
      result_state: row.state,
      conflict_count: 0,
      error_code: null,
      evidence_id: `evidence-${actorId}-integration`,
    });
  };
  event(collector, actorId, actorType, 'git_intent_created', {
    phase,
    stable_key: publication.key,
    target_ref: plan.target,
    expected: plan.expected,
    candidate: plan.candidate,
  });
  publication = await advancePublication(
    publication,
    hash(['publication-scope', fixture.id]),
    deadline,
    fixture.remotes,
    () => Date.now(),
    port,
    save,
  );
  if (publication.state === 'review' && fixture.faults.includes('restart-before-inspect')) {
    collector.mark('first_failure');
    event(collector, actorId, actorType, 'integration_recovery_started', {
      phase: 'recovery',
      stable_key: publication.key,
    });
    publication = await advancePublication(
      publication,
      hash(['publication-scope', fixture.id]),
      deadline,
      fixture.remotes,
      () => Date.now(),
      port,
      save,
    );
  } else if (publication.state === 'review' && fixture.faults.includes('lost-ack')) {
    collector.mark('first_failure');
    event(collector, actorId, actorType, 'integration_recovery_started', {
      phase: 'recovery',
      stable_key: publication.key,
    });
    publication = await advancePublication(
      publication,
      hash(['publication-scope', fixture.id]),
      deadline,
      fixture.remotes,
      () => Date.now(),
      port,
      save,
    );
  }
  const verified = publication.state === 'verified';
  event(collector, actorId, actorType, verified ? 'integration_verified' : 'integration_review', {
    phase,
    status: publication.state,
    stable_key: publication.key,
  });
  collector.artifact({
    evidence_id: `evidence-${actorId}-integration`,
    kind: 'git-integration',
    producer: actorId,
    valid: verified,
    result_state: publication.state,
    candidate: candidateDigest,
  });
  return {
    status: publication.state,
    errorCode: null,
    candidate: candidateDigest,
    targetCorrect: verified,
    remoteCorrect: verified,
    evidenceValid: verified,
  };
}

export async function runFixture({ condition, scenarioId, seed, collector }) {
  if (!CONDITIONS.includes(condition)) throw new Error(`unsupported condition: ${condition}`);
  const fixture = createFixture(scenarioId, seed);
  const workContext = condition === 'baseline' ? 'general-with-git' : 'development-only';
  const integrationActor = condition === 'baseline' ? 'work-a' : 'git-agent';
  const integrationType = condition === 'baseline' ? 'work' : 'git_agent';
  event(collector, 'main', 'main', 'project_opened', {
    phase: 'planning',
    scenario_id: scenarioId,
    condition,
    mode: 'fixture',
  });
  event(collector, 'main', 'main', 'plan_created', {
    phase: 'planning',
    tasks: ['work-a', 'work-b'],
  });
  event(collector, 'main', 'main', 'allocation_reserved', {
    phase: 'planning',
    allocations: ['allocation-work-a', 'allocation-work-b'],
  });
  const workA = await runDevelopment({ fixture, actorId: 'work-a', collector, contextMode: workContext });
  collector.mark('work_a_ready');
  const workB = await runDevelopment({ fixture, actorId: 'work-b', collector, contextMode: workContext });
  collector.mark('work_b_ready');
  collector.mark('development_end');
  event(collector, 'main', 'main', 'worker_reported', {
    phase: 'development',
    status: 'ready-for-integration',
    workers: [workA.actorId, workB.actorId],
  });
  if (condition === 'intervention') {
    collector.mark('intervention_requested');
    event(collector, 'work-a', 'work', 'intervention_requested', {
      phase: 'handoff',
      kind: 'integration',
      reason: 'project-level-git-integration',
    });
    event(collector, 'main', 'main', 'handoff_committed', {
      phase: 'handoff',
      previous_assignment: 'assignment-a',
      next_profile: 'git-agent',
      generation: 1,
    });
    event(collector, 'git-agent', 'git_agent', 'git_agent_started', {
      phase: 'handoff',
      workspace: 'workspace-git-agent',
      context_mode: 'git-specialized',
    });
  }
  collector.mark('integration_start');
  const integration = await runIntegration({
    fixture,
    collector,
    actorId: integrationActor,
    actorType: integrationType,
    contextMode: condition === 'baseline' ? 'general-with-git' : 'git-specialized',
  });
  collector.mark('integration_end');
  const strict = integration.targetCorrect && integration.remoteCorrect && integration.evidenceValid;
  collector.setOutcome({
    condition,
    scenario_id: scenarioId,
    development_success: true,
    integration_success: strict,
    acceptance_success: strict,
    strict_success: strict,
    evidence_valid: integration.evidenceValid,
    target_ref_correct: integration.targetCorrect,
    remote_ref_correct: integration.remoteCorrect,
    manual_intervention: integration.status === 'review' || integration.status === 'conflict',
    integration_status: integration.status,
    integration_error_code: integration.errorCode,
    scenario_outcome_success: scenarioOutcomeSuccess({
      scenario_id: scenarioId,
      development_success: true,
      strict_success: strict,
      integration_status: integration.status,
      target_ref_correct: integration.targetCorrect,
      remote_ref_correct: integration.remoteCorrect,
    }),
  });
  event(collector, 'main', 'main', strict ? 'acceptance_passed' : 'acceptance_failed', {
    phase: 'acceptance',
    status: strict ? 'passed' : 'failed',
    integration_status: integration.status,
  });
  collector.mark('acceptance');
  collector.mark('finish');
  return collector.flush();
}
