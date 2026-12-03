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
 *   invocationRange?: { start: number, end: number, turnId: string },
 * }} OpenCodeTurnOutput
 */

import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  INVOCATION_TURN_ENV,
  readInvocationJournalCount,
} from '../../memory/evidence/host-invocation-ledger.mjs';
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
 *   sessionPlan?: import('../../memory/catalog/memory-core-scenarios.ts').MemoryTurnSessionPlan[],
 *   runProcess?: import('./opencode-transport.ts').RunOpenCodeProcess,
 *   invocationJournal?: string,
 * }} input
 * @returns {Promise<OpenCodeTurnOutput[]>}
 */
export async function runOpenCodeTurns(input) {
  const { model, repo, env, scenarioSignal, prompts, recordDir, maxOutputBytes, sessionPlan } =
    input;
  const runProcess = input.runProcess ?? runBoundedOpenCodeProcess;
  /** @type {OpenCodeTurnOutput[]} */
  const outputs = [];
  /** @type {string | null} */
  let activeSessionId = null;
  for (const [index, prompt] of prompts.entries()) {
    // The shared pipeline fixes the session plan before any turn runs. A `fresh` turn
    // clears the active session so the host starts a brand-new one; a `resume` turn must
    // continue the exact prior session id (a mismatch is a completion failure).
    const mode = sessionPlan?.[index]?.mode ?? (index === 0 ? 'fresh' : 'resume');
    if (mode === 'fresh') activeSessionId = null;
    const resumeWithoutSession = mode === 'resume' && !activeSessionId;
    // Evaluator-controlled ledger attribution: snapshot the journal record count
    // around the turn so the shared pipeline can bind each real invocation to its
    // exact turn. An unreadable journal stamps an invalid range (fail closed).
    const ledgerStart = input.invocationJournal
      ? readInvocationJournalCount(input.invocationJournal)
      : null;
    // A fresh random turn token is injected into the host env for EVERY turn; the
    // fixture shim records it at invocation time, so a delayed/detached command keeps
    // its originating turn's token and can never be re-attributed to a later turn.
    const turnId = randomUUID();
    const invocation = buildOpenCodeInvocation({
      model,
      workspace: repo,
      prompt,
      ...(activeSessionId ? { sessionId: activeSessionId } : {}),
    });
    invocation.env = { ...env, [INVOCATION_TURN_ENV]: turnId };
    const capture = await runProcess({
      invocation,
      prompt,
      signal: scenarioSignal,
      maxOutputBytes,
    });
    const evidence =
      capture.kind === 'completed' ? normalizeOpenCodeTurn(capture.stdout) : undefined;
    // Fail closed like the Behavior/Reasoning bindings: any malformed JSONL line
    // means the turn evidence is incomplete, never a completed turn.
    if (evidence && evidence.malformedLines > 0) {
      evidence.completed = false;
      evidence.completionError = `malformed-jsonl:${evidence.malformedLines}`;
    }
    if (evidence && resumeWithoutSession) {
      evidence.completed = false;
      evidence.completionError = 'resume-without-session';
    }
    if (evidence?.sessionId) {
      if (mode === 'resume') {
        if (evidence.sessionId !== activeSessionId) {
          evidence.completed = false;
          evidence.completionError = 'session-id-mismatch';
        }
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
      ...(input.invocationJournal
        ? {
            invocationRange: {
              start: ledgerStart ?? -1,
              end: readInvocationJournalCount(input.invocationJournal) ?? -1,
              turnId,
            },
          }
        : {}),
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

/**
 * Normalize the turn's final reply: the last non-empty assistant text part of a
 * completed turn. An incomplete turn exposes no reply (null), so the recall
 * behavior gate stays inconclusive rather than judging partial output.
 * @param {OpenCodeTurnOutput} output
 * @returns {string | null}
 */
export function openCodeTurnReply(output) {
  if (output.evidence?.completed !== true) return null;
  const texts = output.evidence.assistantText
    .map((text) => text.trim())
    .filter((text) => text.length > 0);
  return texts.at(-1) ?? null;
}
