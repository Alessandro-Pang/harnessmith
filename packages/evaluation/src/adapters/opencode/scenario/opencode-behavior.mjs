/**
 * OpenCode behavior scenario binding. The shared, host-neutral scenario engine
 * (fixture → turns → assertions → semantic review → finalization) stays
 * untouched; this module only injects the OpenCode host binding (auth/env,
 * session/transport, normalized typed observation, judge transport) and maps the
 * persisted run record onto the runner's attempt classification. Scenario
 * prompts, fixtures, assertions, and oracles come from the shared catalog and
 * engine, never from this adapter.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { readNpmPackageTarball } from '../../../../../../scripts/release/package/npm-tarball.ts';
import { runHostScenario } from '../../../scenarios/engine/execution.mjs';
import { sanitizeAndBoundOpenCodeArtifact } from '../opencode-artifacts.mjs';
import { openCodeTempDir } from '../opencode-environment.ts';
import { classifyOpenCodeAttempt } from '../opencode-outcome.ts';
import { installOpenCodeHarness } from './opencode-auth.mjs';
import { createScenarioEvidence } from './opencode-evidence.mjs';
import { runSemanticReview } from './opencode-judge.ts';
import { createScenarioObservation } from './opencode-observation.mjs';

/**
 * @param {{
 *   scenarioId: string, attempt: number, repository: string, candidate: string,
 *   expectedPackageSha256: string, outputRoot: string, model: string, hostVersion: string,
 *   deadlineMs: number, scenarioBudgetMs: number, matrixBudgetMs: number, maxOutputBytes: number,
 *   signal: AbortSignal, runProcess?: import('../opencode-transport.ts').RunOpenCodeProcess,
 * }} input
 */
function prepareBehaviorRun(input) {
  const { scenarioId, repository, candidate, outputRoot, model, hostVersion } = input;
  if (!scenarioId || !isAbsolute(candidate) || !isAbsolute(outputRoot) || !model) {
    throw new Error(
      'usage: executeOpenCodeBehaviorCase requires scenario, candidate, output, model',
    );
  }
  if (process.env.HARNESS_EVAL_FIXTURE_ONLY === '1') {
    throw new Error('OpenCode fixture-only inspection requires a disposable evaluator process');
  }
  if (
    !Number.isSafeInteger(input.maxOutputBytes) ||
    input.maxOutputBytes < 1 ||
    input.maxOutputBytes > 1024 * 1024
  ) {
    throw new Error('OpenCode Host output limit must be an integer from 1 to 1048576');
  }
  /** @type {{ scenarios: import('../../../scenarios/support/types.mjs').AssertionScenario[] }} */
  const catalog = JSON.parse(
    readFileSync(
      join(repository, 'packages/evaluation/catalog/behavior', 'scenarios.v1.json'),
      'utf8',
    ),
  );
  const scenario = catalog.scenarios.find((item) => item.id === scenarioId);
  if (!scenario) throw new Error(`unknown scenario: ${scenarioId}`);
  const stamp = new Date()
    .toISOString()
    .replaceAll(/[-:.TZ]/g, '')
    .slice(0, 14);
  const runId = `opencode-${scenarioId}-${stamp}-${randomUUID().slice(0, 8)}`;
  const runRoot = join(tmpdir(), `kyrbis-opencode-scenario-${randomUUID()}`);
  const repo = join(runRoot, 'repo');
  const home = join(runRoot, 'home');
  const memory = join(runRoot, 'global-memory', 'memory');
  const personal = join(runRoot, 'personal-data', 'personal');
  const temp = join(repo, '.harness-eval-tmp');
  const packageRoot = join(runRoot, 'candidate');
  const recordDir = join(outputRoot, runId);
  mkdirSync(recordDir, { recursive: true });
  const budgetMs = Math.max(1, Math.min(input.scenarioBudgetMs, input.deadlineMs - Date.now()));
  const scenarioSignal = AbortSignal.any([input.signal, AbortSignal.timeout(budgetMs)]);
  /** @type {import('./opencode-host-observation.mjs').OpenCodeHostState & { model: string }} */
  const state = {
    model,
    envOverrides: {},
    hostVersion,
    modelVersion: 'unspecified',
    ...(input.runProcess ? { runProcess: input.runProcess } : {}),
    persistCapture: (turn, content) =>
      writeFileSync(join(recordDir, `host-turn-${turn}.json`), content, { flag: 'wx' }),
  };
  return {
    scenario,
    runId,
    runRoot,
    repo,
    home,
    memory,
    personal,
    temp,
    packageRoot,
    outerBin: join(packageRoot, 'bin', 'kyrbis.mjs'),
    runtimeBin: join(packageRoot, 'bin', 'krx.mjs'),
    recordDir,
    scenarioSignal,
    state,
    evaluatorErrors: /** @type {string[]} */ ([]),
  };
}

/**
 * @param {ReturnType<typeof prepareBehaviorRun>} run
 * @param {Parameters<typeof prepareBehaviorRun>[0]} input
 */
function behaviorExecutionContext(run, input) {
  const { state } = run;
  return {
    scenarioId: input.scenarioId,
    scenario: run.scenario,
    host: 'opencode',
    hostProduct: 'OpenCode',
    evaluatorName: 'Kyrbis OpenCode L3 matrix evaluator',
    hostAdapter: {
      createObservation: (/** @type {any} */ config) => createScenarioObservation(config, state),
      createEvidence: createScenarioEvidence,
      installHostHarness: (
        /** @type {any} */ config,
        /** @type {Record<string, string>} */ commonEnv,
        /** @type {(path: string) => void} */ setConfigHome,
      ) => installOpenCodeHarness(config, commonEnv, setConfigHome, state),
    },
    runJudge: (
      /** @type {import('../../../scenarios/engine/execution-types.mjs').ScenarioJudgeInput} */ judgeInput,
    ) =>
      runSemanticReview({
        ...judgeInput,
        ...(input.runProcess ? { runProcess: input.runProcess } : {}),
      }),
    repository: input.repository,
    nodeBin: process.execPath,
    candidate: input.candidate,
    outputRoot: input.outputRoot,
    model: input.model,
    maxOutputBytes: input.maxOutputBytes,
    scenarioBudgetMs: input.scenarioBudgetMs,
    matrixBudgetMs: input.matrixBudgetMs,
    attempt: input.attempt,
    scenarioSignal: run.scenarioSignal,
    memoryAutopilotScenarios: new Set([
      'memory-autopilot-unprompted',
      'memory-autopilot-phase-only',
      'memory-autopilot-multi-task',
      'memory-profile-cross-task-recall',
    ]),
    runId: run.runId,
    runRoot: run.runRoot,
    repo: run.repo,
    home: run.home,
    memory: run.memory,
    personal: run.personal,
    temp: run.temp,
    hostTempRoots: [openCodeTempDir(run.runRoot)],
    packageRoot: run.packageRoot,
    outerBin: run.outerBin,
    runtimeBin: run.runtimeBin,
    recordDir: run.recordDir,
    evaluatorErrors: run.evaluatorErrors,
  };
}

/**
 * One behavior case through the shared scenario engine with the OpenCode binding.
 * @param {Parameters<typeof prepareBehaviorRun>[0]} input
 * @returns {Promise<import('../../../planning/eval-runner.ts').HostEvalAttemptResult>}
 */
export async function executeOpenCodeBehaviorCase(input) {
  const run = prepareBehaviorRun(input);
  try {
    const tarball = readNpmPackageTarball(input.candidate);
    if (input.expectedPackageSha256 && tarball.sha256 !== input.expectedPackageSha256) {
      throw new Error('Behavior candidate artifact digest differs from the authorized candidate');
    }
    await runHostScenario(behaviorExecutionContext(run, input));
    if (input.signal.aborted) {
      return { outcome: 'infra-inconclusive', termination: 'transport-failure' };
    }
    const record = JSON.parse(readFileSync(join(run.recordDir, 'run.json'), 'utf8'));
    if (record.scenarioId !== input.scenarioId) {
      return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
    }
    return classifyOpenCodeAttempt(record.verdict?.outcome, false, record.execution?.termination);
  } catch (error) {
    if (input.signal.aborted) {
      return { outcome: 'infra-inconclusive', termination: 'transport-failure' };
    }
    mkdirSync(input.outputRoot, { recursive: true });
    writeFileSync(
      join(input.outputRoot, 'process-error.json'),
      sanitizeAndBoundOpenCodeArtifact(
        JSON.stringify({ message: error instanceof Error ? error.message : String(error) }),
        256 * 1024,
        run.state.envOverrides,
      ).content,
      { flag: 'wx' },
    );
    return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
  } finally {
    try {
      rmSync(run.runRoot, { recursive: true, force: true });
    } catch {
      // Disposable workspace cleanup must never mask the attempt classification.
    }
  }
}
