/**
 * Claude production recall behavior review binding. Normalizes/redacts the final
 * replies through the real adapter `claudeTurnReply` and runs the trusted semantic
 * judge through the shared production review step (never a test-only injection).
 * Forwarded-secret redaction covers the judge evidence and every shared evidence
 * sink so producers and the independent scorer observe identical bytes.
 */
import type { MemoryScenario } from '../../memory/catalog/memory-catalog.js';
import {
  type MemoryScenarioReview,
  reviewMemoryScenario,
} from '../../memory/scenario/memory-scenario-review.mjs';
import type { RunHostProcess } from '../../runner/host-process.js';
import { forwardedClaudeSecrets, redactClaudeForwardedSecrets } from './claude-artifacts.js';
import { runClaudeSemanticReview } from './claude-judge.js';
import type { ClaudeTurnOutput } from './claude-turns.js';
import { claudeTurnReply } from './claude-writer-evidence.js';

/** Redact the exact secrets forwarded into the Claude fixture/ambient environment. */
export function claudeEvidenceRedaction(env: NodeJS.ProcessEnv): (text: string) => string {
  return (text) =>
    redactClaudeForwardedSecrets(text, [
      ...forwardedClaudeSecrets(env),
      ...forwardedClaudeSecrets(process.env),
    ]);
}

/** Run the production recall behavior review for one executed Claude memory case. */
export function reviewClaudeRecall(input: {
  scenario: MemoryScenario;
  repo: string;
  recordDir: string;
  model: string;
  outputs: ClaudeTurnOutput[];
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  runJudgeProcess?: RunHostProcess;
}): Promise<MemoryScenarioReview> {
  const { scenario, repo, recordDir, model, outputs, env, signal, runJudgeProcess } = input;
  return reviewMemoryScenario(
    { scenario, repo, recordDir, model },
    { outputs },
    {
      turnReply: (output) => claudeTurnReply(output as ClaudeTurnOutput),
      redactEvidence: claudeEvidenceRedaction(env),
      runBehaviorJudge: (judgeInput) =>
        runClaudeSemanticReview({
          ...judgeInput,
          ...(runJudgeProcess ? { runProcess: runJudgeProcess } : {}),
        }),
    },
    { signal },
  );
}
