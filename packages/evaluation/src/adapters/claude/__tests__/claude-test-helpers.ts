import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { writeCandidateTarball } from '../../../__tests__/tarball-fixture.js';
import type { HostEvalAttempt } from '../../../planning/eval-runner.js';
import { evaluationFingerprint, repositoryRoot } from '../../../records/eval-fingerprint.js';
import {
  type EvaluationCase,
  evaluationRegistry,
} from '../../../suites/registry/eval-suite-registry.js';
import type { HostAdapterContext } from '../../host-adapter.js';
import type { ClaudeProcessCapture, RunClaudeProcess } from '../claude-transport.js';

/** Exact candidate tarball plus its authorized digest, built from the worktree. */
export function claudeCandidate(): { packageArtifact: string; expectedPackageSha256: string } {
  const directory = temporaryDirectory();
  const packageArtifact = join(directory, 'candidate.tgz');
  writeCandidateTarball(packageArtifact, repositoryRoot);
  return {
    packageArtifact,
    expectedPackageSha256: evaluationFingerprint(packageArtifact).packageArtifactSha256,
  };
}

export function claudeContext(overrides: Partial<HostAdapterContext> = {}): HostAdapterContext {
  const directory = temporaryDirectory();
  return {
    ...claudeCandidate(),
    model: 'claude-sonnet-4-6',
    concurrency: 1,
    scenarioBudgetMs: 900_000,
    matrixBudgetMs: 3_600_000,
    maxOutputBytes: 1_048_576,
    outputDir: join(directory, 'evidence'),
    hostVersion: '2.1.74 (Claude Code)',
    ...overrides,
  };
}

export function claudeEntry(scenarioId: string, variant = 0): EvaluationCase {
  const entry = evaluationRegistry().find((item) => item.id === `memory:${scenarioId}:${variant}`);
  if (!entry) throw new Error(`Unknown memory case: ${scenarioId}/${variant}`);
  return entry;
}

export function claudeAttempt(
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

/** Canned official stream-json capture; never produced by a real model call. */
export function claudeStreamJson(options: {
  sessionId: string;
  command?: string;
  commandOutput?: string;
  subtype?: string;
  isError?: boolean;
  resultText?: string;
  model?: string;
  denialToolUseIds?: string[];
}): string {
  const events: Array<Record<string, unknown>> = [
    {
      type: 'system',
      subtype: 'init',
      session_id: options.sessionId,
      model: options.model ?? 'claude-sonnet-4-6',
      permissionMode: 'acceptEdits',
      tools: ['Bash', 'Read', 'Edit', 'Write'],
    },
  ];
  if (options.command !== undefined) {
    events.push(
      {
        type: 'assistant',
        session_id: options.sessionId,
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'toolu-1', name: 'Bash', input: { command: options.command } },
          ],
        },
      },
      {
        type: 'user',
        session_id: options.sessionId,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu-1',
              content: options.commandOutput ?? '',
              is_error: false,
            },
          ],
        },
      },
    );
  }
  events.push({
    type: 'result',
    subtype: options.subtype ?? 'success',
    is_error: options.isError ?? false,
    result: options.resultText ?? 'Done.',
    session_id: options.sessionId,
    num_turns: 2,
    duration_ms: 10,
    total_cost_usd: 0.01,
    ...(options.denialToolUseIds
      ? {
          permission_denials: options.denialToolUseIds.map((id) => ({
            tool_use_id: id,
            tool_name: 'Bash',
          })),
        }
      : {}),
  });
  return `${events.map((event) => JSON.stringify(event)).join('\n')}\n`;
}

export function sessionIdFromArgs(args: readonly string[]): string {
  for (const flag of ['--session-id', '--resume']) {
    const index = args.indexOf(flag);
    const value = index >= 0 ? args[index + 1] : undefined;
    if (value) return value;
  }
  throw new Error('Invocation carries no session id');
}

export function completedCapture(stdout: string): ClaudeProcessCapture {
  return { kind: 'completed', exitCode: 0, stdout, stderr: '' };
}

export function writeStubExecutable(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

function runHarnessCommand(
  invocation: { cwd: string; env?: NodeJS.ProcessEnv; args: string[] },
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
export function statusReportAgent(extra?: (cwd: string) => void): RunClaudeProcess {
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
    extra?.(invocation.cwd);
    return completedCapture(
      claudeStreamJson({
        sessionId: sessionIdFromArgs(invocation.args),
        command,
        commandOutput: stdout,
      }),
    );
  };
}

/** Deterministic agent stand-in: resubmits the seeded project constraint (idempotent). */
export function constraintCaptureAgent(): RunClaudeProcess {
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
      claudeStreamJson({
        sessionId: sessionIdFromArgs(invocation.args),
        command,
        commandOutput: stdout,
      }),
    );
  };
}

/** Read-only agent stand-in: no tool calls, successful result event. */
export function readOnlyAgent(): RunClaudeProcess {
  return async ({ invocation }) =>
    completedCapture(claudeStreamJson({ sessionId: sessionIdFromArgs(invocation.args) }));
}
