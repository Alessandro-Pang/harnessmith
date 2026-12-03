import type { HostEvalAttemptResult } from '../../../planning/eval-runner.js';
import type { RunOpenCodeProcess } from '../opencode-transport.js';

export interface OpenCodeBehaviorCaseInput {
  scenarioId: string;
  attempt: number;
  repository: string;
  candidate: string;
  expectedPackageSha256: string;
  outputRoot: string;
  model: string;
  hostVersion: string;
  /** Absolute epoch-ms deadline from the runner attempt. */
  deadlineMs: number;
  scenarioBudgetMs: number;
  matrixBudgetMs: number;
  maxOutputBytes: number;
  signal: AbortSignal;
  /** Injectable real-process transport; tests never call the OpenCode model. */
  runProcess?: RunOpenCodeProcess;
}

/** One behavior case through the shared scenario engine with the OpenCode binding. */
export declare function executeOpenCodeBehaviorCase(
  input: OpenCodeBehaviorCaseInput,
): Promise<HostEvalAttemptResult>;