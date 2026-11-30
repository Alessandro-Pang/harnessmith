/**
 * Codex Memory host turn runner (adapter-side transport/session concern).
 * Executes the catalog prompts as bounded Codex turns and persists sanitized
 * per-turn captures. Shared scenario orchestration consumes the outputs.
 *
 * @typedef {{
 *   status: number | null,
 *   stdout: string,
 *   stderr: string,
 *   kind: string,
 *   reason: unknown,
 *   completion: import('../../../scenarios/support/types.mjs').TurnCompletion | null,
 *   prompt: string,
 * }} CodexMemoryHostOutput
 */

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sanitizeAndBoundArtifact } from '../../../scenarios/support/artifacts.mjs';
import { evaluateCodexTurnCompletion } from '../codex-completion.ts';
import { executeMemoryHostTurn } from './memory-host-runtime.ts';

/**
 * @param {{
 *   model: string,
 *   repo: string,
 *   memory: string,
 *   env: NodeJS.ProcessEnv,
 *   scenarioSignal: AbortSignal,
 *   prompts: string[],
 *   recordDir: string,
 *   maxOutputBytes: number,
 * }} input
 * @returns {Promise<CodexMemoryHostOutput[]>}
 */
export async function runMemoryHostTurns(input) {
  const { model, repo, memory, env, scenarioSignal, prompts, recordDir, maxOutputBytes } = input;
  /** @type {CodexMemoryHostOutput[]} */
  const outputs = [];
  for (const prompt of prompts) {
    const capture = await executeMemoryHostTurn({
      model,
      workspace: repo,
      memoryParent: dirname(memory),
      prompt,
      env,
      signal: scenarioSignal,
      maxOutputBytes,
    });
    const status =
      capture.kind === 'completed' ? 0 : 'exitCode' in capture ? capture.exitCode : null;
    const output = {
      status,
      stdout: 'stdout' in capture ? capture.stdout : '',
      stderr: 'stderr' in capture ? capture.stderr : '',
      kind: capture.kind,
      reason: 'reason' in capture ? capture.reason : null,
      completion:
        capture.kind === 'completed'
          ? evaluateCodexTurnCompletion({
              status: capture.exitCode,
              signal: null,
              error: null,
              stdout: capture.stdout,
              stderr: capture.stderr,
            })
          : null,
      prompt,
    };
    outputs.push(output);
    writeFileSync(
      join(recordDir, `host-${outputs.length}.json`),
      sanitizeAndBoundArtifact(JSON.stringify(output, null, 2), 3 * 1024 * 1024).content,
    );
    if (capture.kind !== 'completed' || output.completion?.completed !== true) break;
  }
  return outputs;
}

/**
 * Normalize a Codex turn output into the shared verification turn signal.
 * @param {CodexMemoryHostOutput} output
 */
export function codexMemoryTurnSignal(output) {
  return { kind: output.kind, completed: output.completion?.completed === true };
}
