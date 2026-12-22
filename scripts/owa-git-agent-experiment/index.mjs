import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { ExperimentCollector } from './collector.mjs';
import { CONDITIONS, helpText, isoNow, parseArgs, SCENARIOS } from './contract.mjs';

function gitRevision() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: process.cwd(), encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function conditionList(condition) {
  return condition === 'both' ? [...CONDITIONS] : [condition];
}

function safeId(value) {
  return value.toLowerCase().replaceAll(/[^a-z0-9._-]+/g, '-');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(helpText());
    return;
  }
  if (options.listScenarios) {
    console.log(
      JSON.stringify(
        SCENARIOS.map(({ id, title, complexity, description, faults }) => ({
          id,
          title,
          complexity,
          description,
          faults,
        })),
        null,
        2,
      ),
    );
    return;
  }
  if (!['fixture', 'live'].includes(options.mode)) throw new Error('mode must be fixture or live');
  const runner =
    options.mode === 'fixture'
      ? (await import('./adapters.mjs')).runFixture
      : (await import('./live.mjs')).runLive;
  const experimentId = `experiment-${Date.now()}-${process.pid}`;
  const outputDir = resolve(options.out, experimentId);
  mkdirSync(outputDir, { recursive: true });
  const manifest = {
    experiment_id: experimentId,
    mode: options.mode,
    created_at: isoNow(),
    repository_revision: gitRevision(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    condition: options.condition,
    scenarios: options.scenarios,
    repetitions: options.repetitions,
    seed: options.seed,
    data_contract: 'owa-git-agent-experiment/v1',
    model_id: options.mode === 'fixture' ? 'fixture' : options.model,
    evidence_scope:
      options.mode === 'fixture' ? 'synthetic-fixture-only' : 'synthetic-project-with-live-model',
  };
  const collector = new ExperimentCollector({ outputDir, manifest });
  for (const scenarioId of options.scenarios) {
    for (let replicate = 1; replicate <= options.repetitions; replicate++) {
      const seed = options.seed + replicate - 1;
      for (const condition of conditionList(options.condition)) {
        const runId = [
          'run',
          condition,
          safeId(scenarioId),
          String(replicate).padStart(3, '0'),
          String(seed),
        ].join('-');
        const run = collector.beginRun({
          run_id: runId,
          experiment_id: experimentId,
          scenario_id: scenarioId,
          replicate_id: replicate,
          seed,
          condition,
          mode: options.mode,
          model_id: options.mode === 'fixture' ? 'fixture' : options.model,
          owa_version: 'source',
          arcs_version: 'source',
          initial_commit: 'fixture',
          target_ref: 'refs/heads/main',
        });
        try {
          await runner({ condition, scenarioId, seed, collector: run, model: options.model });
        } catch (error) {
          run.mark('first_failure');
          run.mark('finish');
          run.setOutcome({
            condition,
            scenario_id: scenarioId,
            development_success: false,
            integration_success: false,
            acceptance_success: false,
            strict_success: false,
            evidence_valid: false,
            target_ref_correct: false,
            remote_ref_correct: false,
            manual_intervention: true,
            integration_status: 'error',
            integration_error_code: error instanceof Error ? error.message : String(error),
          });
          run.event({
            actor_id: 'experiment-runner',
            actor_type: 'validator',
            event_type: 'run_failed',
            phase: 'acceptance',
            error: error instanceof Error ? error.message : String(error),
          });
          run.flush();
        }
      }
    }
  }
  const summaries = collector.flush();
  const completed = summaries.filter((row) => row.strict_success).length;
  const output = {
    experiment_id: experimentId,
    output_dir: outputDir,
    runs: summaries.length,
    strict_success: completed,
    strict_success_rate: summaries.length ? completed / summaries.length : 0,
    by_condition: Object.fromEntries(
      CONDITIONS.map((condition) => {
        const group = summaries.filter((row) => row.condition === condition);
        const success = group.filter((row) => row.strict_success).length;
        return [
          condition,
          {
            runs: group.length,
            strict_success: success,
            strict_success_rate: group.length ? success / group.length : 0,
          },
        ];
      }),
    ),
  };
  console.log(JSON.stringify(output, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
