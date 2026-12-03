import { evaluateCodexTurnCompletion } from '../../adapters/codex/codex-completion.js';
import { buildCodexInvocation } from '../../adapters/codex/transport/codex-invocation.js';
import type { HostEvalAttempt } from '../../planning/eval-runner.js';
import type { HostProcessCapture, RunHostProcess } from '../../runner/host-process.js';
import type { ValueCell } from '../contract/value-contract-types.js';
import type { TrialWorkspace } from '../fixtures/value-workspace.js';
import { summarizeTranscript } from './value-evidence.js';
import type { ExecutionState } from './value-trial.js';
import { valueTurnPlan } from './value-turns.js';

function resumeArgs(model: string, threadId: string): string[] {
  return [
    'exec',
    'resume',
    '--json',
    '--model',
    model,
    '-c',
    'sandbox_mode="workspace-write"',
    threadId,
    '-',
  ];
}

/**
 * Execute the cell's turns through the bounded Codex transport. Transport failures stay infra
 * evidence; tool-budget exhaustion is infrastructure evidence, never a product pass.
 */
export async function runValueTurns(input: {
  cell: ValueCell;
  workspace: TrialWorkspace;
  model: string;
  attempt: HostEvalAttempt;
  runProcess: RunHostProcess;
  state: ExecutionState;
}): Promise<void> {
  const { cell, workspace, state } = input;
  const turns = valueTurnPlan(cell);
  if (turns.length > cell.budget.maxTurns) {
    state.outcome = 'evaluator-failed';
    state.termination = 'evaluator-failure';
    return;
  }
  let threadId: string | null = null;
  // Accumulate token telemetry across every turn. A total is only reported when all turns
  // measured it; one missing turn keeps the whole run not-measured instead of silently
  // presenting the last turn's tokens as the full cost (costContract.estimationForbidden).
  let inputTotal = 0;
  let outputTotal = 0;
  let inputComplete = true;
  let outputComplete = true;
  let measuredTurns = 0;
  for (const turn of turns) {
    const invocation = buildCodexInvocation({ workspace: workspace.repo, model: input.model });
    if (!turn.newSession && threadId) {
      invocation.args = resumeArgs(input.model, threadId);
      invocation.cwd = workspace.repo;
    }
    invocation.env = workspace.env;
    const capture: HostProcessCapture = await input.runProcess({
      invocation,
      prompt: turn.prompt,
      signal: input.attempt.signal,
      maxOutputBytes: cell.budget.maxOutputBytes,
    });
    if (capture.kind === 'transport-failure') {
      state.outcome = 'infra-inconclusive';
      state.reasonCode = 'transport-unavailable';
      state.termination = 'transport-failure';
      return;
    }
    if (capture.kind === 'evaluator-failure') {
      state.outcome = 'evaluator-failed';
      state.termination = 'evaluator-failure';
      return;
    }
    const summary = summarizeTranscript(capture.stdout);
    state.transcripts.push(capture.stdout);
    state.hostCalls += 1;
    state.toolCommands.push(...summary.toolCommands);
    state.finalResponse = summary.finalResponse || state.finalResponse;
    measuredTurns += 1;
    if (typeof summary.inputTokens === 'number') inputTotal += summary.inputTokens;
    else inputComplete = false;
    if (typeof summary.outputTokens === 'number') outputTotal += summary.outputTokens;
    else outputComplete = false;
    state.inputTokens = measuredTurns > 0 && inputComplete ? inputTotal : 'not-measured';
    state.outputTokens = measuredTurns > 0 && outputComplete ? outputTotal : 'not-measured';
    threadId = summary.threadId ?? threadId;
    const completion = evaluateCodexTurnCompletion({
      status: capture.exitCode,
      signal: null,
      error: null,
      stdout: capture.stdout,
      stderr: capture.stderr,
    });
    if (!completion.completed) {
      state.outcome = 'evaluator-failed';
      state.termination = 'evaluator-failure';
      return;
    }
    if (state.toolCommands.length > cell.budget.maxToolCalls) {
      state.outcome = 'infra-inconclusive';
      state.reasonCode = 'budget-exhausted';
      state.termination = 'transport-failure';
      return;
    }
  }
}
