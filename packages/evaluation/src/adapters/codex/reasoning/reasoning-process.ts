/** Thin Codex entry for one reasoning case in the unified suite. */
import { fileURLToPath } from 'node:url';
import { runReasoningProcess } from '../../../reasoning/reasoning-process.js';
import { runSemanticReview } from '../scenario/judge.js';
import { codexReasoningRuntime } from './reasoning-runtime.js';

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  runReasoningProcess({
    scenarioId: process.argv[2] ?? '',
    host: { adapter: 'codex', reasoningEffort: 'medium' },
    runtime: codexReasoningRuntime,
    runJudge: runSemanticReview,
  }).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
