/**
 * Codex Memory host turn runner (adapter-side transport/session concern).
 * Executes the catalog prompts as bounded Codex turns and persists sanitized
 * per-turn captures. Shared scenario orchestration consumes the outputs.
 *
 * Session contract: the shared pipeline fixes `sessionPlan` before any turn
 * runs. A `fresh` turn clears the active thread and starts a brand-new Codex
 * session; a `resume` turn continues the exact prior thread id via `exec resume`
 * and fails closed unless the resumed turn reports the same id. A fresh turn is
 * only ephemeral when no later turn resumes it; otherwise it persists so the
 * thread id can be recorded and resumed.
 *
 * @typedef {{
 *   status: number | null,
 *   stdout: string,
 *   stderr: string,
 *   kind: string,
 *   reason: unknown,
 *   completion: import('../../../scenarios/support/types.mjs').TurnCompletion | null,
 *   prompt: string,
 *   sessionMode: import('../../../memory/catalog/memory-core-scenarios.ts').MemoryTurnSessionMode,
 *   threadId: string | null,
 *   sessionError: string | null,
 *   invocationRange?: { start: number, end: number, turnId: string },
 * }} CodexMemoryHostOutput
 * @typedef {import('../../../memory/catalog/memory-core-scenarios.ts').MemoryTurnSessionMode} SessionMode
 * @typedef {import('../../../runner/host-process.ts').HostProcessCapture} HostCapture
 * @typedef {import('../../../scenarios/support/types.mjs').TurnCompletion} TurnCompletion
 * @typedef {{
 *   mode: SessionMode,
 *   threadId: string | null,
 *   resumeWithoutSession: boolean,
 *   persistent: boolean,
 * }} TurnSessionDecision
 */

import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  INVOCATION_TURN_ENV,
  readInvocationJournalCount,
} from '../../../memory/evidence/host-invocation-ledger.mjs';
import { sanitizeAndBoundArtifact } from '../../../scenarios/support/artifacts.mjs';
import { evaluateCodexTurnCompletion } from '../codex-completion.ts';
import { parseCodexThreadId } from '../transport/codex-turn.mjs';
import { executeMemoryHostTurn } from './memory-host-runtime.ts';

/**
 * Decide one turn's session contract from the fixed plan.
 * @param {SessionMode[]} modes
 * @param {number} index
 * @param {string | null} activeThreadId
 * @returns {TurnSessionDecision}
 */
function decideTurnSession(modes, index, activeThreadId) {
  const mode = modes[index] ?? 'fresh';
  const threadId = mode === 'fresh' ? null : activeThreadId;
  return {
    mode,
    threadId,
    resumeWithoutSession: mode === 'resume' && !threadId,
    // A fresh turn must persist its session when a later turn resumes it.
    persistent: modes.slice(index + 1).includes('resume'),
  };
}

/**
 * Execute one bounded Codex turn honoring the session decision.
 * @param {{
 *   model: string,
 *   workspace: string,
 *   memoryParent: string,
 *   prompt: string,
 *   env: NodeJS.ProcessEnv,
 *   signal: AbortSignal,
 *   maxOutputBytes: number,
 * }} base
 * @param {TurnSessionDecision} decision
 * @param {import('../../../runner/host-process.ts').RunHostProcess} [runProcess]
 */
async function executePlannedTurn(base, decision, runProcess) {
  return executeMemoryHostTurn({
    ...base,
    ...(decision.threadId ? { threadId: decision.threadId } : {}),
    ephemeral: !decision.persistent,
    ...(runProcess ? { runProcess } : {}),
  });
}

/** @param {HostCapture} capture */
function turnStatus(capture) {
  return capture.kind === 'completed' ? 0 : 'exitCode' in capture ? capture.exitCode : null;
}

/** @param {HostCapture} capture */
function turnCompletion(capture) {
  if (capture.kind !== 'completed') return null;
  return evaluateCodexTurnCompletion({
    status: capture.exitCode,
    signal: null,
    error: null,
    stdout: capture.stdout,
    stderr: capture.stderr,
  });
}

/**
 * Classify the session outcome of a turn and derive the next active thread id.
 * Only a completed turn touches session state; session errors fail closed.
 * @param {string} captureStdout
 * @param {TurnCompletion | null} completion
 * @param {TurnSessionDecision} decision
 * @returns {{ sessionError: string | null, threadId: string | null }}
 */
function classifyTurnSession(captureStdout, completion, decision) {
  const unchanged = { sessionError: null, threadId: decision.threadId };
  if (completion?.completed !== true) return unchanged;
  if (decision.resumeWithoutSession) {
    return { sessionError: 'resume-without-session', threadId: decision.threadId };
  }
  if (decision.mode === 'resume') {
    // A resume turn must continue the exact prior thread id.
    try {
      const resumedThreadId = parseCodexThreadId(captureStdout);
      if (resumedThreadId !== decision.threadId) {
        return { sessionError: 'session-id-mismatch', threadId: decision.threadId };
      }
    } catch {
      return { sessionError: 'resume-thread-id-missing', threadId: decision.threadId };
    }
    return unchanged;
  }
  if (decision.persistent) {
    // Record the thread id so the next resume turn can continue it.
    try {
      return { sessionError: null, threadId: parseCodexThreadId(captureStdout) };
    } catch {
      return { sessionError: 'fresh-thread-id-missing', threadId: decision.threadId };
    }
  }
  return unchanged;
}

/**
 * Persist one sanitized per-turn capture in execution order.
 * @param {string} recordDir
 * @param {number} turnNumber
 * @param {CodexMemoryHostOutput} output
 */
function persistTurnArtifact(recordDir, turnNumber, output) {
  writeFileSync(
    join(recordDir, `host-${turnNumber}.json`),
    sanitizeAndBoundArtifact(JSON.stringify(output, null, 2), 3 * 1024 * 1024).content,
  );
}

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
 *   sessionPlan?: import('../../../memory/catalog/memory-core-scenarios.ts').MemoryTurnSessionPlan[],
 *   runProcess?: import('../../../runner/host-process.ts').RunHostProcess,
 *   invocationJournal?: string,
 * }} input
 * @returns {Promise<CodexMemoryHostOutput[]>}
 */
export async function runMemoryHostTurns(input) {
  const {
    model,
    repo,
    memory,
    env,
    scenarioSignal,
    prompts,
    recordDir,
    maxOutputBytes,
    sessionPlan,
    runProcess,
  } = input;
  // The plan is fixed before any turn runs; never reconstruct it afterwards. The
  // fallback mirrors the shared default (first turn fresh, follow-ups resume).
  const modes = prompts.map(
    (_prompt, index) => sessionPlan?.[index]?.mode ?? (index === 0 ? 'fresh' : 'resume'),
  );
  /** @type {CodexMemoryHostOutput[]} */
  const outputs = [];
  /** @type {string | null} */
  let activeThreadId = null;
  for (const [index, prompt] of prompts.entries()) {
    const decision = decideTurnSession(modes, index, activeThreadId);
    // Evaluator-controlled ledger attribution (when a fixture journal is supplied):
    // snapshot the record count around the turn; an unreadable journal fails closed.
    // NOTE: Codex installs no fixture shim today (no shimDir binding), so the shared
    // pipeline never supplies invocationJournal and this ledger path stays dormant —
    // Codex keeps the strict text evidence path. The token injection/range binding is
    // kept identical to OpenCode so a future Codex shim inherits the same fail-closed
    // turn attribution without a second contract.
    const ledgerStart = input.invocationJournal
      ? readInvocationJournalCount(input.invocationJournal)
      : null;
    const turnId = randomUUID();
    const capture = await executePlannedTurn(
      {
        model,
        workspace: repo,
        memoryParent: dirname(memory),
        prompt,
        env: { ...env, [INVOCATION_TURN_ENV]: turnId },
        signal: scenarioSignal,
        maxOutputBytes,
      },
      decision,
      runProcess,
    );
    const completion = turnCompletion(capture);
    const captureStdout = 'stdout' in capture ? capture.stdout : '';
    const { sessionError, threadId } = classifyTurnSession(captureStdout, completion, decision);
    activeThreadId = threadId;
    const output = {
      status: turnStatus(capture),
      stdout: captureStdout,
      stderr: 'stderr' in capture ? capture.stderr : '',
      kind: capture.kind,
      reason: 'reason' in capture ? capture.reason : null,
      completion:
        completion && sessionError
          ? { ...completion, completed: false, reasons: [...completion.reasons, sessionError] }
          : completion,
      prompt,
      sessionMode: decision.mode,
      threadId: activeThreadId,
      sessionError,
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
    persistTurnArtifact(recordDir, outputs.length, output);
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
