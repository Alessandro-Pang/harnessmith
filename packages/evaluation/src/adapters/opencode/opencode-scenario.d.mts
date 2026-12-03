import type { HostEvalAttemptResult } from '../../planning/eval-runner.js';
import type { RunOpenCodeProcess } from './opencode-transport.js';

export interface OpenCodeMemoryCaseInput {
  scenarioId: string;
  variant: number;
  repository: string;
  candidate: string;
  expectedPackageSha256: string;
  outputRoot: string;
  model: string;
  hostVersion: string;
  /** Absolute epoch-ms deadline from the runner attempt. */
  deadlineMs: number;
  scenarioBudgetMs: number;
  maxOutputBytes: number;
  signal: AbortSignal;
  /** Injectable real-process transport; tests never call the OpenCode model. */
  runProcess?: RunOpenCodeProcess;
  /** Injectable semantic-judge transport; tests never call a judge model. The
   *  shared strict judge orchestration (prompt/validation/parameters) still runs. */
  runJudgeProcess?: RunOpenCodeProcess;
}

/** One Core memory case through the shared Memory pipeline with the OpenCode binding. */
export declare function executeOpenCodeMemoryCase(
  input: OpenCodeMemoryCaseInput,
): Promise<HostEvalAttemptResult>;
