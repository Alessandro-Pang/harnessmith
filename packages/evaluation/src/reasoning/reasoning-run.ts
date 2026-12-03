import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { HostProcessCapture } from '../runner/host-process.js';
import { parseSingleJsonObject } from '../scenarios/support/command-tokens.mjs';
import type { HostSuiteOptions } from '../suites/execution/eval-suite-options.js';
import { reasoningEvaluatorFailure } from './reasoning-failure.js';
import { preflightReasoningScenario } from './reasoning-preflight.js';
import { getReasoningScenario } from './reasoning-scenarios.js';
import type { ReasoningAttempt, ReasoningResult, ReasoningScenario } from './reasoning-types.js';
import type { ResultWriteObservationChannel } from './reasoning-write-observation.js';

export type ReasoningFixture = {
  repo: string;
  memory: string;
  env: NodeJS.ProcessEnv;
  /** Evaluator-controlled result-write observation channel; absent fails closed. */
  observation?: ResultWriteObservationChannel;
  /**
   * Exact candidate route report for the preflight; defaults to the extracted
   * `<root>/candidate` runtime beside the fixture repo. Test fixtures may bind
   * a deterministic probe; production always runs the candidate under test.
   */
  routeProbe?: (prompt: string) => unknown;
  cleanup: () => void;
};

type ReasoningHostTurnInput = {
  workspace: string;
  memoryParent: string;
  model: string;
  prompt: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  maxOutputBytes: number;
};

/**
 * Host-specific parts of one reasoning case. The shared flow owns fixture
 * lifecycle, budgets, and result persistence; concrete adapters supply the
 * fixture preparation, the bounded host turn, and the trace observation.
 */
export type ReasoningHostRuntime = {
  prepareFixture: (options: HostSuiteOptions, scenario: ReasoningScenario) => ReasoningFixture;
  executeTurn: (input: ReasoningHostTurnInput) => Promise<HostProcessCapture>;
  buildResult: (
    scenario: ReasoningScenario,
    repo: string,
    capture: HostProcessCapture,
    observation?: ResultWriteObservationChannel,
  ) => ReasoningResult;
};

/**
 * The exact candidate runtime's route report for the scenario prompt. Both
 * Host fixtures extract the candidate tarball to `<root>/candidate` beside
 * `<root>/repo`; the probe runs that exact runtime (never an ambient one) with
 * the fixture environment, so routability is proven against the artifact
 * under test. Any failure is a preflight problem, not a host behavior claim.
 */
function candidateRouteProbe(fixture: ReasoningFixture): (prompt: string) => unknown {
  const candidateBin = join(dirname(fixture.repo), 'candidate', 'bin', 'krx.mjs');
  return (prompt: string) => {
    const result = spawnSync(process.execPath, [candidateBin, 'route', '--json', prompt], {
      cwd: fixture.repo,
      env: fixture.env,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      timeout: 30_000,
    });
    if (result.status !== 0) {
      throw new Error(
        `candidate route exited ${result.status}: ${result.stderr || result.error?.message}`,
      );
    }
    const report = parseSingleJsonObject(result.stdout);
    if (!report) throw new Error('candidate route emitted no single JSON report');
    return report;
  };
}

async function runReasoningScenario(
  options: HostSuiteOptions,
  scenario: ReasoningScenario,
  attempt: ReasoningAttempt | undefined,
  runtime: ReasoningHostRuntime,
): Promise<ReasoningResult> {
  const fixture = runtime.prepareFixture(options, scenario);
  try {
    // Scenario preflight: the exact prompt/schema/fixture must be self-consistent
    // and routable by the candidate runtime before any host turn consumes budget.
    const preflight = preflightReasoningScenario(scenario, {
      routeReport: fixture.routeProbe ?? candidateRouteProbe(fixture),
    });
    if (!preflight.ok) {
      return reasoningEvaluatorFailure(
        scenario,
        `reasoning-preflight-failed:${preflight.problems.join('; ')}`,
      );
    }
    const started = await runtime.executeTurn({
      workspace: fixture.repo,
      memoryParent: fixture.memory,
      model: options.model,
      prompt: scenario.prompt,
      env: fixture.env,
      signal: attempt?.signal ?? AbortSignal.timeout(options.scenarioBudgetMs),
      maxOutputBytes: options.maxOutputBytes,
    });
    return runtime.buildResult(scenario, fixture.repo, started, fixture.observation);
  } finally {
    fixture.cleanup();
  }
}

/** Execute one scenario; retry and ordering policy remain in the unified suite. */
export async function executeReasoningScenario(
  options: HostSuiteOptions,
  scenarioId: string,
  attempt: ReasoningAttempt | undefined,
  runtime: ReasoningHostRuntime,
): Promise<ReasoningResult> {
  const result = await runReasoningScenario(
    attempt
      ? { ...options, scenarioBudgetMs: Math.min(options.scenarioBudgetMs, attempt.deadlineMs) }
      : options,
    getReasoningScenario(scenarioId),
    attempt,
    runtime,
  );
  mkdirSync(options.outputDir, { recursive: true });
  writeFileSync(
    join(options.outputDir, `${scenarioId}.json`),
    `${JSON.stringify(result, null, 2)}\n`,
    {
      flag: 'w',
    },
  );
  return result;
}
