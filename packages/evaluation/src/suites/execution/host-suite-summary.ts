import type { runPromptRouteBenchmark } from '../../benchmarks/prompt-route/prompt-route-benchmark-lib.js';
import type { evaluateCoverage } from '../../contracts/eval-coverage.js';
import type { collectSuiteArtifacts, SuiteCaseResult } from '../evidence/eval-suite-evidence.js';
import type { SuiteJudgeEvidence } from '../scoring/eval-suite-judge-artifacts.js';

export type HostSuiteSummary = {
  schemaVersion: 3;
  recordType: 'host-evaluation-suite';
  candidateSha256: string;
  /** Shared host-neutral evaluator contract digest. */
  contractSha256: string;
  /** Digest of exactly this host adapter's execution domain and dispatch identity. */
  adapterSha256: string;
  host: { adapter: string; version: string; model: string; reasoningEffort: string };
  startedAt: string;
  finishedAt: string;
  promptRoute: ReturnType<typeof runPromptRouteBenchmark>;
  coverage: ReturnType<typeof evaluateCoverage>;
  circuitOpen: boolean;
  results: SuiteCaseResult[];
  /** Exact calibration inputs used by Judge-resolved cases, persisted with the suite. */
  judgeEvidence?: SuiteJudgeEvidence;
  artifacts: ReturnType<typeof collectSuiteArtifacts>;
  result: 'passed' | 'failed' | 'inconclusive';
  /** Core-only summaries list every unsupported case and cannot pass the full gate. */
  selection?: { mode: 'full' | 'core'; supportedCaseIds: string[]; unsupportedCaseIds: string[] };
};
