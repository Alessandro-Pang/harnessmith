import type { HostEvalAttempt, HostEvalAttemptResult } from '../../planning/eval-runner.js';
import { runBoundedHostProcess } from '../../runner/host-process.js';
import type { ValueContract } from '../contract/value-contract.js';
import { prepareTrialWorkspace } from '../fixtures/value-workspace.js';
import type { ValueRunBindings } from './value-arms.js';
import type { ValueTrialPlan } from './value-plan.js';
import { executeValueTrial, type ResolvedTrialOptions } from './value-trial.js';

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
