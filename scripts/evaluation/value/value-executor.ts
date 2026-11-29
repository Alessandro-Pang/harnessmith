import { runBoundedHostProcess } from '../codex/transport/eval-codex-transport.js';
import type { HostEvalAttempt, HostEvalAttemptResult } from '../planning/eval-runner.js';
import type { ValueRunBindings } from './value-arms.js';
import type { ValueContract } from './value-contract.js';
import type { ValueTrialPlan } from './value-plan.js';
import { executeValueTrial, type ResolvedTrialOptions } from './value-trial.js';
import { prepareTrialWorkspace } from './value-workspace.js';

export interface ValueExecutorOptions {
  contract: ValueContract;
  bindings: ValueRunBindings;
  plans: ValueTrialPlan[];
  hostVersion: string;
  model: string;
  outputDir: string;
  runProcess?: ResolvedTrialOptions['runProcess'];
  prepare?: ResolvedTrialOptions['prepare'];
  now?: () => number;
}

/** One trial executor for the shared bounded runner; scenarioId is the armId/cellId trial id. */
export function createValueTrialExecutor(
  options: ValueExecutorOptions,
): (attempt: HostEvalAttempt) => Promise<HostEvalAttemptResult> {
  const resolved: ResolvedTrialOptions = {
    contract: options.contract,
    bindings: options.bindings,
    plans: options.plans,
    hostVersion: options.hostVersion,
    model: options.model,
    outputDir: options.outputDir,
    runProcess: options.runProcess ?? runBoundedHostProcess,
    prepare: options.prepare ?? prepareTrialWorkspace,
    now: options.now ?? Date.now,
  };
  return (attempt) => executeValueTrial(resolved, attempt);
}
