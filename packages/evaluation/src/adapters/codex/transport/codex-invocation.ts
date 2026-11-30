import { isAbsolute } from 'node:path';
import type { HostEvalAttempt, HostEvalAttemptResult } from '../../../planning/eval-runner.js';
import {
  type CompletedHostProcessCapture,
  type HostProcessCapture,
  type HostProcessInvocation,
  type RunHostProcess,
  runBoundedHostProcess,
} from '../../../runner/host-process.js';
import { evaluateCodexTurnCompletion } from '../codex-completion.js';

const maximumHostOutputBytes = 1024 * 1024;

type HostBehaviorResult = Extract<HostEvalAttemptResult, { termination: 'completed' }>;

export function buildCodexInvocation(options: {
  executable?: string;
  model?: string;
  workspace: string;
}): HostProcessInvocation {
  if (!isAbsolute(options.workspace)) {
    throw new Error('Codex Host Eval requires an absolute workspace path');
  }
  const executable = options.executable ?? 'codex';
  return {
    executable,
    args: [
      'exec',
      ...(options.model ? ['--model', options.model] : []),
      '--json',
      '--ephemeral',
      '--approve-for-me',
      '--skip-git-repo-check',
      '--cd',
      options.workspace,
      '-',
    ],
    cwd: options.workspace,
  };
}

export function createCodexHostEvalExecutor(options: {
  workspace: string;
  executable?: string;
  model?: string;
  environment?: NodeJS.ProcessEnv;
  maxOutputBytes?: number;
  promptForScenario: (scenarioId: string) => string;
  runProcess?: RunHostProcess;
  observeCapture?: (capture: HostProcessCapture) => void;
  evaluate: (
    capture: CompletedHostProcessCapture,
    attempt: HostEvalAttempt,
  ) => Promise<HostBehaviorResult>;
}): (attempt: HostEvalAttempt) => Promise<HostEvalAttemptResult> {
  const invocation = {
    ...buildCodexInvocation(options),
    ...(options.environment === undefined ? {} : { env: options.environment }),
  };
  const runProcess = options.runProcess ?? runBoundedHostProcess;
  const maxOutputBytes = options.maxOutputBytes ?? maximumHostOutputBytes;
  return async (attempt) => {
    const capture = await runProcess({
      invocation,
      prompt: options.promptForScenario(attempt.scenarioId),
      signal: attempt.signal,
      maxOutputBytes,
    });
    options.observeCapture?.(capture);
    if (capture.kind === 'transport-failure') {
      return { outcome: 'infra-inconclusive', termination: 'transport-failure' };
    }
    if (capture.kind === 'evaluator-failure') {
      return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
    }
    if (
      !evaluateCodexTurnCompletion({
        status: capture.exitCode,
        signal: null,
        error: null,
        stdout: capture.stdout,
        stderr: capture.stderr,
      }).completed
    ) {
      return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
    }
    try {
      return await options.evaluate(capture, attempt);
    } catch {
      return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
    }
  };
}
