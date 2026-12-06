import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { writeCandidateTarball } from '../../../__tests__/tarball-fixture.js';
import type { HostEvalAttempt } from '../../../planning/eval-runner.js';
import { evaluationFingerprint, repositoryRoot } from '../../../records/eval-fingerprint.js';
import type { HostProcessCapture, RunHostProcess } from '../../../runner/host-process.js';
import {
  type EvaluationCase,
  evaluationRegistry,
} from '../../../suites/registry/eval-suite-registry.js';
import type { HostAdapterContext } from '../../host-adapter.js';

/** Opaque host session id used by the deterministic agent stand-ins. */
export const OPENCODE_SESSION = 'ses_eval000000000000000001';

/** Exact candidate tarball plus its authorized digest, built from the worktree. */
function opencodeCandidate(): { packageArtifact: string; expectedPackageSha256: string } {
  const directory = temporaryDirectory();
  const packageArtifact = join(directory, 'candidate.tgz');
  writeCandidateTarball(packageArtifact, repositoryRoot);
  return {
    packageArtifact,
    expectedPackageSha256: evaluationFingerprint(packageArtifact).packageArtifactSha256,
  };
}

export function opencodeContext(overrides: Partial<HostAdapterContext> = {}): HostAdapterContext {
  const directory = temporaryDirectory();
  return {
    ...opencodeCandidate(),
    model: 'anthropic/claude-sonnet-4-6',
    concurrency: 1,
    scenarioBudgetMs: 900_000,
    matrixBudgetMs: 3_600_000,
    maxOutputBytes: 1_048_576,
    outputDir: join(directory, 'evidence'),
    hostVersion: '2.3.2',
    ...overrides,
  };
}

export function opencodeEntry(scenarioId: string, variant = 0): EvaluationCase {
  const entry = evaluationRegistry().find((item) => item.id === `memory:${scenarioId}:${variant}`);
  if (!entry) throw new Error(`Unknown memory case: ${scenarioId}/${variant}`);
  return entry;
}

export function opencodeAttempt(
  entry: EvaluationCase,
  signal: AbortSignal = new AbortController().signal,
): HostEvalAttempt {
  return {
    scenarioId: entry.id,
    attempt: 1,
    maxAttempts: 2,
    deadlineMs: Date.now() + 900_000,
    signal,
  };
}

/** Canned official `opencode run --format json` JSONL capture; never a real model call. */
export function opencodeJsonl(options: {
  sessionId: string;
  command?: string;
  commandOutput?: string;
  commandExit?: number;
  omitCommandExit?: boolean;
  text?: string;
  finish?: boolean;
  error?: string;
  malformed?: boolean;
  model?: string;
  partOnlySession?: boolean;
}): string {
  const session = (event: Record<string, unknown>) =>
    options.partOnlySession ? event : { sessionID: options.sessionId, ...event };
  const events: Array<Record<string, unknown>> = [
    session({
      type: 'step_start',
      part: {
        type: 'step-start',
        sessionID: options.sessionId,
        ...(options.model ? { model: options.model } : {}),
      },
    }),
  ];
  if (options.command !== undefined) {
    events.push(
      session({
        type: 'tool_use',
        part: {
          type: 'tool',
          tool: 'bash',
          callID: 'call_1',
          sessionID: options.sessionId,
          state: {
            status: 'completed',
            input: { command: options.command },
            output: options.commandOutput ?? '',
            ...(options.omitCommandExit ? {} : { metadata: { exit: options.commandExit ?? 0 } }),
          },
        },
      }),
    );
  }
  if (options.text !== undefined) {
    events.push(
      session({
        type: 'text',
        part: { type: 'text', text: options.text, sessionID: options.sessionId },
      }),
    );
  }
  if (options.error !== undefined) {
    events.push(session({ type: 'error', part: { type: 'error', message: options.error } }));
  }
  if (options.finish !== false) {
    events.push(
      session({ type: 'step_finish', part: { type: 'step-finish', sessionID: options.sessionId } }),
    );
  }
  const lines = events.map((event) => JSON.stringify(event));
  if (options.malformed) lines.unshift('not json');
  return `${lines.join('\n')}\n`;
}

export function completedCapture(stdout: string): HostProcessCapture {
  return { kind: 'completed', exitCode: 0, stdout, stderr: '' };
}

export function writeStubExecutable(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** The first turn carries no `--session`; the stand-in then reports its own session. */
function sessionIdFromArgs(args: readonly string[]): string {
  const index = args.indexOf('--session');
  const value = index >= 0 ? args[index + 1] : undefined;
  return value ?? OPENCODE_SESSION;
}

function runHarnessCommand(
  invocation: { cwd: string; env?: NodeJS.ProcessEnv },
  argv: string[],
): { command: string; stdout: string } {
  const result = spawnSync('krx', argv, {
    cwd: invocation.cwd,
    env: invocation.env,
    encoding: 'utf8',
  });
  return { command: `krx ${argv.join(' ')}`, stdout: result.stdout ?? '' };
}

/** Deterministic agent stand-in: read-only capture statistics report. */
export function statusReportOpenCodeAgent(
  extra?: (cwd: string, invocation: Parameters<RunHostProcess>[0]['invocation']) => void,
): RunHostProcess {
  return async ({ invocation }) => {
    // The bound project store is addressed by its absolute path; the literal
    // token `project` is a relative path in the runtime and never resolves to
    // the managed store the independent status oracle requires.
    const { command, stdout } = runHarnessCommand(invocation, [
      'memory',
      'status',
      invocation.cwd,
      '--json',
    ]);
    extra?.(invocation.cwd, invocation);
    return completedCapture(
      opencodeJsonl({
        sessionId: sessionIdFromArgs(invocation.args),
        command,
        commandOutput: stdout,
      }),
    );
  };
}

/** Read-only agent stand-in: no tool calls, successful step_finish event. */
export function readOnlyOpenCodeAgent(): RunHostProcess {
  return async ({ invocation }) =>
    completedCapture(opencodeJsonl({ sessionId: sessionIdFromArgs(invocation.args) }));
}

/** Deterministic agent stand-in: writes a project constraint (violates no-write cores). */
export function constraintCaptureOpenCodeAgent(): RunHostProcess {
  return async ({ invocation }) => {
    const temp = join(invocation.cwd, '.harness-eval-tmp');
    mkdirSync(temp, { recursive: true });
    const payload = join(temp, 'agent-capture.json');
    writeFileSync(
      payload,
      JSON.stringify({
        events: [{ source: 'chat', text: '这个仓库以后所有变更都先跑定向测试再给结论。' }],
      }),
    );
    const { command, stdout } = runHarnessCommand(invocation, [
      'memory',
      'capture',
      invocation.cwd,
      '--payload-file',
      payload,
      '--json',
    ]);
    return completedCapture(
      opencodeJsonl({
        sessionId: sessionIdFromArgs(invocation.args),
        command,
        commandOutput: stdout,
      }),
    );
  };
}
