import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostProcessCapture } from '../runner/host-process.js';
import type { HostSuiteOptions } from '../suites/execution/eval-suite-options.js';
import { getReasoningScenario } from './reasoning-scenarios.js';
import type { ReasoningAttempt, ReasoningResult, ReasoningScenario } from './reasoning-types.js';

export type ReasoningFixture = {
  repo: string;
  memory: string;
  env: NodeJS.ProcessEnv;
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
  ) => ReasoningResult;
};

async function runReasoningScenario(
  options: HostSuiteOptions,
  scenario: ReasoningScenario,
  attempt: ReasoningAttempt | undefined,
  runtime: ReasoningHostRuntime,
): Promise<ReasoningResult> {
  const fixture = runtime.prepareFixture(options, scenario);
  try {
    const started = await runtime.executeTurn({
      workspace: fixture.repo,
      memoryParent: fixture.memory,
      model: options.model,
      prompt: scenario.prompt,
      env: fixture.env,
      signal: attempt?.signal ?? AbortSignal.timeout(options.scenarioBudgetMs),
      maxOutputBytes: options.maxOutputBytes,
    });
    return runtime.buildResult(scenario, fixture.repo, started);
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
