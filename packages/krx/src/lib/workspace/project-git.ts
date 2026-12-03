import { statSync } from 'node:fs';
import { dirname } from 'node:path';
import { sanitizeGitEnvironment } from '@kyrbis/shared/git/environment';
import { resolveGitExecutable } from '@kyrbis/shared/git/executable';
import { classifyGitFailure } from '@kyrbis/shared/git/failure';
import { execaSync } from 'execa';
import type { ProjectSnapshot, Runtime } from '../../types.js';
import {
  DEFAULT_GIT_TIMEOUT_MS,
  GitCommandError,
  type GitRunResult,
  gitCommandError,
  runGit,
} from '../filesystem/git/run-git.js';

export interface ProjectSnapshotOptions {
  gitTimeoutMs?: number;
  runtime?: Runtime;
  /**
   * Memory-owned provider for the `memory` snapshot field. The workspace area
   * never imports Memory readers; callers that need the field inject the
   * memory-area implementation. Without a provider the field reports the
   * conventional projection path as uninitialized.
   */
  memorySnapshot?: (root: string, runtime?: Runtime) => ProjectSnapshot['memory'];
}

export interface ProjectGitBudget {
  deadline: number;
  exhausted: boolean;
}

export function createProjectGitBudget(options: ProjectSnapshotOptions): ProjectGitBudget {
  const timeout = options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 30_000)
    throw new Error(`Invalid Git timeout: ${timeout}`);
  return { deadline: Date.now() + timeout, exhausted: false };
}

/**
 * Producer-side stdout budget: the Git child is stopped as soon as its output
 * exceeds the cap, instead of buffering the full output and limiting afterwards.
 */
export class GitOutputBudgetError extends GitCommandError {
  constructor(readonly maxOutputBytes: number) {
    super('failed', `Git command output exceeded its ${maxOutputBytes} byte producer budget`);
    this.name = 'GitOutputBudgetError';
  }
}

function projectGitArgs(path: string, args: string[]): string[] {
  return [
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.untrackedCache=false',
    '-C',
    statSync(path).isDirectory() ? path : dirname(path),
    ...args,
  ];
}

function handleGitRunResult(
  result: GitRunResult,
  args: string[],
  budget: ProjectGitBudget,
): Buffer | null {
  if (result.ok) return result.stdout;
  if (result.kind === 'timeout') {
    budget.exhausted = true;
    throw result.error;
  }
  if (result.kind === 'not-repository') return null;
  const details = result.stderr.toString('utf8');
  if (
    result.kind === 'failed' &&
    args[0] === 'rev-parse' &&
    args.includes('HEAD') &&
    /ambiguous argument|unknown revision|needed a single revision/i.test(details)
  ) {
    return null;
  }
  throw result.error;
}

/**
 * The shared runner keeps a fixed 20 MiB buffer; workspace producers that need
 * a tighter stdout cap run Git here with an explicit `maxBuffer` so oversized
 * output is stopped at the producer. Failure classification stays shared.
 */
function runGitBounded(
  args: string[],
  rawArgs: string[],
  budget: ProjectGitBudget,
  maxOutputBytes: number,
): Buffer | null {
  const timeout = budget.deadline - Date.now();
  if (timeout < 1) {
    budget.exhausted = true;
    throw new GitCommandError('timeout', 'Git command timed out');
  }
  const executable = resolveGitExecutable(process.platform);
  if (!executable) throw new GitCommandError('unavailable', 'Git executable is unavailable');
  const result = execaSync(executable, args, {
    encoding: 'buffer',
    env: sanitizeGitEnvironment(process.env),
    extendEnv: false,
    maxBuffer: maxOutputBytes,
    reject: false,
    stdin: 'ignore',
    stripFinalNewline: false,
    timeout,
  });
  if (!result.failed) return Buffer.from(result.stdout || []);
  if (result.isMaxBuffer) {
    budget.exhausted = true;
    throw new GitOutputBudgetError(maxOutputBytes);
  }
  const timedOut = result.timedOut || Date.now() >= budget.deadline;
  const failure = { ...result, timedOut };
  const kind = classifyGitFailure(failure);
  if (kind === 'not-repository') return null;
  return handleGitRunResult(
    {
      ok: false,
      kind,
      stderr: Buffer.from(result.stderr || []),
      error: gitCommandError(failure, kind),
    },
    rawArgs,
    budget,
  );
}

export function projectGitRaw(
  path: string,
  args: string[],
  budget: ProjectGitBudget,
  maxOutputBytes?: number,
): Buffer | null {
  if (maxOutputBytes !== undefined) {
    if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 1)
      throw new Error(`Invalid Git output budget: ${maxOutputBytes}`);
    return runGitBounded(projectGitArgs(path, args), args, budget, maxOutputBytes);
  }
  const result = runGit(projectGitArgs(path, args), { deadline: budget.deadline });
  return handleGitRunResult(result, args, budget);
}

export function projectGit(path: string, args: string[], budget: ProjectGitBudget): string | null {
  return projectGitRaw(path, args, budget)?.toString('utf8').trim() ?? null;
}
