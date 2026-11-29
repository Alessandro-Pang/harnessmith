/**
 * OpenCode Memory host turn runner (adapter-side transport/session concern).
 * Executes the catalog prompts as bounded `opencode run` turns and persists
 * per-turn captures through the OpenCode artifact helper, which redacts every
 * forwarded provider-secret literal before the shared sanitizer runs. The first
 * turn starts a fresh host session; follow-up turns resume the observed session
 * id. The prompt text is never modified.
 *
 * @typedef {{
 *   prompt: string,
 *   sessionId: string | null,
 *   capture: import('../../runner/host-process.ts').HostProcessCapture,
 *   evidence?: import('./opencode-normalize.ts').OpenCodeTurnEvidence,
 * }} OpenCodeTurnOutput
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sanitizeAndBoundOpenCodeArtifact } from './opencode-artifacts.mjs';
import { normalizeOpenCodeTurn } from './opencode-normalize.ts';
import { buildOpenCodeInvocation, runBoundedOpenCodeProcess } from './opencode-transport.ts';

/**
 * @param {{
 *   model: string,
 *   repo: string,
 *   env: NodeJS.ProcessEnv,
 *   scenarioSignal: AbortSignal,
 *   prompts: string[],
 *   recordDir: string,
 *   maxOutputBytes: number,
 *   runProcess?: import('./opencode-transport.ts').RunOpenCodeProcess,
 * }} input
 * @returns {Promise<OpenCodeTurnOutput[]>}
 */
export async function runOpenCodeTurns(input) {
  const { model, repo, env, scenarioSignal, prompts, recordDir, maxOutputBytes } = input;
  const runProcess = input.runProcess ?? runBoundedOpenCodeProcess;
  /** @type {OpenCodeTurnOutput[]} */
  const outputs = [];
  /** @type {string | null} */
  let activeSessionId = null;
  for (const prompt of prompts) {
    const invocation = buildOpenCodeInvocation({
      model,
      workspace: repo,
      prompt,
      ...(activeSessionId ? { sessionId: activeSessionId } : {}),
    });
    invocation.env = env;
    const capture = await runProcess({
      invocation,
      prompt,
      signal: scenarioSignal,
      maxOutputBytes,
    });
    const evidence =
      capture.kind === 'completed' ? normalizeOpenCodeTurn(capture.stdout) : undefined;
    if (evidence?.sessionId) {
      if (activeSessionId && evidence.sessionId !== activeSessionId) {
        evidence.completed = false;
        evidence.completionError = 'session-id-mismatch';
      } else {
        activeSessionId = evidence.sessionId;
      }
    }
    /** @type {OpenCodeTurnOutput} */
    const output = {
      prompt,
      sessionId: activeSessionId,
      capture,
      ...(evidence ? { evidence } : {}),
    };
    outputs.push(output);
    writeFileSync(
      join(recordDir, `host-${outputs.length}.json`),
      sanitizeAndBoundOpenCodeArtifact(JSON.stringify(output, null, 2), 3 * 1024 * 1024, env)
        .content,
    );
    if (capture.kind !== 'completed' || evidence?.completed !== true) break;
  }
  return outputs;
}

/**
 * Normalize one turn output into the shared verification turn signal.
 * @param {OpenCodeTurnOutput} output
 */
export function openCodeTurnSignal(output) {
  return { kind: output.capture.kind, completed: output.evidence?.completed === true };
}
