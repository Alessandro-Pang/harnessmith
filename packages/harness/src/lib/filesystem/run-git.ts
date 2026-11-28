import { sanitizeGitEnvironment } from '@harnessmith/shared/git/environment';
import { resolveGitExecutable } from '@harnessmith/shared/git/executable';
import {
  classifyGitFailure,
  type GitFailureKind,
  type GitFailureResult,
  gitFailureMessage,
} from '@harnessmith/shared/git/failure';
import { execaSync } from 'execa';

export const DEFAULT_GIT_TIMEOUT_MS = 5_000;
const GIT_MAX_BUFFER = 20 * 1024 * 1024;

/** @public */
export class GitCommandError extends Error {
  readonly kind: Exclude<GitFailureKind, 'not-repository'>;

  constructor(kind: Exclude<GitFailureKind, 'not-repository'>, message: string) {
    super(message);
    this.name = 'GitCommandError';
    this.kind = kind;
  }
}

export interface RunGitOptions {
  deadline?: number;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export type GitRunResult =
  | { ok: true; stdout: Buffer }
  | { ok: false; kind: 'not-repository'; stderr: Buffer }
  | {
      ok: false;
      kind: Exclude<GitFailureKind, 'not-repository'>;
      stderr: Buffer;
      error: GitCommandError;
    };

function outputBuffer(value: string | Uint8Array | undefined): Buffer {
  return Buffer.from(value || []);
}

/** @public */
export function gitCommandError(
  result: GitFailureResult,
  kind: Exclude<GitFailureKind, 'not-repository'>,
): GitCommandError {
  return new GitCommandError(kind, gitFailureMessage(result, kind));
}

function gitTimeout({ deadline, timeoutMs = DEFAULT_GIT_TIMEOUT_MS }: RunGitOptions): number {
  return deadline === undefined ? timeoutMs : deadline - Date.now();
}

function failedRun(result: GitFailureResult): Exclude<GitRunResult, { ok: true }> {
  const kind = classifyGitFailure(result);
  const stderr = outputBuffer(result.stderr);
  if (kind === 'not-repository') return { ok: false, kind, stderr };
  return { ok: false, kind, stderr, error: gitCommandError(result, kind) };
}

export function runGit(args: string[], options: RunGitOptions = {}): GitRunResult {
  const timeout = gitTimeout(options);
  if (timeout < 1) {
    return failedRun({
      failed: true,
      isMaxBuffer: false,
      shortMessage: 'shared Git deadline exhausted',
      timedOut: true,
    });
  }
  const executable = resolveGitExecutable(process.platform);
  if (!executable) {
    return failedRun({
      code: 'ENOENT',
      failed: true,
      isMaxBuffer: false,
      timedOut: false,
    });
  }
  const result = execaSync(executable, args, {
    encoding: 'buffer',
    env: sanitizeGitEnvironment(options.env ?? process.env),
    extendEnv: false,
    maxBuffer: GIT_MAX_BUFFER,
    reject: false,
    stdin: 'ignore',
    stripFinalNewline: false,
    timeout,
  });
  if (!result.failed) return { ok: true, stdout: outputBuffer(result.stdout) };
  const timedOut =
    result.timedOut || (options.deadline !== undefined && Date.now() >= options.deadline);
  return failedRun({ ...result, timedOut });
}
