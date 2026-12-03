import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import {
  classifyEvaluatorProcessResult,
  executeEvaluatorProcess,
} from '../../runner/evaluator-process.js';
import { attemptDirectory } from '../../suites/evidence/eval-suite-evidence.js';
import type { HostAdapter, HostProbeResult } from '../host-adapter.js';
import { probeOpenCodeCli } from './opencode-probe.js';
import { executeOpenCodeMemoryCase } from './opencode-scenario.mjs';
import { isOpenCodeSupportedCase } from './opencode-support.js';
import type { RunOpenCodeProcess } from './opencode-transport.js';
import { executeOpenCodeBehaviorCase } from './scenario/opencode-behavior.mjs';

/** Disposable OpenCode reasoning entry bound into the shared reasoning flow. */
const openCodeReasoningEntry = fileURLToPath(
  new URL('./reasoning/reasoning-process.ts', import.meta.url),
);

export interface OpenCodeAdapterDeps {
  /** Injectable real-process transport; tests never call the OpenCode model. */
  runProcess?: RunOpenCodeProcess;
  /** Injectable semantic-judge transport for the Memory recall behavior review;
   *  tests never call a judge model. The shared strict judge orchestration still runs. */
  runJudgeProcess?: RunOpenCodeProcess;
  /** Injectable probe; the default only runs `opencode --version` and `run --help`. */
  probe?: () => Promise<HostProbeResult>;
}

/**
 * OpenCode HostAdapter. Binds every supported registry family to the same shared
 * scenario/oracle pipelines: behavior through the shared scenario engine, Memory
 * through the shared Memory pipeline, and reasoning through the shared reasoning
 * flow (disposable entry). The adapter only owns auth/env isolation, session
 * fresh/resume, bounded transport, JSONL normalization, and typed observation;
 * `--auto` is never used and output caps, cancellation, and provider-secret
 * redaction are preserved end to end.
 *
 * The declared executable subset lives in `opencode-support`; the suite owns
 * unsupported-case classification (`evaluator-inconclusive`), and the defensive
 * guard below keeps direct adapter use fail-closed as well.
 */
export function createOpenCodeAdapter(deps: OpenCodeAdapterDeps = {}): HostAdapter {
  return {
    id: 'opencode',
    // Declared effort policy. The probed v2.3.2 run contract exposes no effort
    // flag, so the policy is declared for the suite identity, not host-enforced.
    reasoningEffort: 'medium',
    probe: deps.probe ?? probeOpenCodeCli,
    execute: async (entry, attempt, context) => {
      if (!isOpenCodeSupportedCase(entry)) {
        return { outcome: 'evaluator-inconclusive', termination: 'semantic-review-required' };
      }
      const outputDir = attemptDirectory(context.outputDir, entry, attempt.attempt);
      if (entry.family === 'memory') {
        return executeOpenCodeMemoryCase({
          scenarioId: entry.sourceId,
          variant: entry.promptVariant ?? 0,
          repository: repositoryRoot,
          candidate: context.packageArtifact,
          expectedPackageSha256: context.expectedPackageSha256,
          outputRoot: outputDir,
          model: context.model,
          hostVersion: context.hostVersion,
          deadlineMs: attempt.deadlineMs,
          scenarioBudgetMs: context.scenarioBudgetMs,
          maxOutputBytes: context.maxOutputBytes,
          signal: attempt.signal,
          ...(deps.runProcess ? { runProcess: deps.runProcess } : {}),
          ...(deps.runJudgeProcess ? { runJudgeProcess: deps.runJudgeProcess } : {}),
        });
      }
      if (entry.family === 'behavior') {
        return executeOpenCodeBehaviorCase({
          scenarioId: entry.sourceId,
          attempt: attempt.attempt,
          repository: repositoryRoot,
          candidate: context.packageArtifact,
          expectedPackageSha256: context.expectedPackageSha256,
          outputRoot: outputDir,
          model: context.model,
          hostVersion: context.hostVersion,
          deadlineMs: attempt.deadlineMs,
          scenarioBudgetMs: context.scenarioBudgetMs,
          matrixBudgetMs: context.matrixBudgetMs,
          maxOutputBytes: context.maxOutputBytes,
          signal: attempt.signal,
          ...(deps.runProcess ? { runProcess: deps.runProcess } : {}),
        });
      }
      mkdirSync(outputDir, { recursive: true });
      const result = await executeEvaluatorProcess({
        entry: openCodeReasoningEntry,
        args: [entry.sourceId, String(entry.promptVariant ?? 0)],
        outputDir,
        attempt,
        packageArtifact: context.packageArtifact,
        model: context.model,
        hostVersion: context.hostVersion,
        scenarioBudgetMs: context.scenarioBudgetMs,
        matrixBudgetMs: context.matrixBudgetMs,
        maxOutputBytes: context.maxOutputBytes,
        expectedPackageSha256: context.expectedPackageSha256,
        deadlineMs: attempt.deadlineMs,
      });
      if (!result.isCanceled && result.exitCode !== 0) {
        // Diagnostic only; it can never satisfy a passing record requirement.
        writeFileSync(
          join(outputDir, 'process-error.json'),
          JSON.stringify({ exitCode: result.exitCode, outputLimit: result.isMaxBuffer === true }),
          { flag: 'wx' },
        );
      }
      return classifyEvaluatorProcessResult(result, { scenarioId: entry.sourceId });
    },
  };
}
