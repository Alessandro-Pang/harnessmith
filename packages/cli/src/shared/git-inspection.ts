import { sanitizeGitEnvironment } from '@harnessmith/shared/git/environment';
import { resolveGitExecutable } from '@harnessmith/shared/git/executable';
import {
  classifyGitFailure,
  type GitFailureResult,
  gitFailureMessage,
} from '@harnessmith/shared/git/failure';
import { execaSync } from 'execa';

type GitFailureKind = 'not-repository' | 'unavailable' | 'timeout' | 'permission' | 'failed';

export type GitInspection =
  | { ok: true; stdout: string }
  | { ok: false; kind: GitFailureKind; message: string };

function gitFailure(result: GitFailureResult): Exclude<GitInspection, { ok: true }> {
  const kind = classifyGitFailure(result);
  return { ok: false, kind, message: gitFailureMessage(result, kind) };
}

export function inspectGit(root: string, args: string[], timeout = 5_000): GitInspection {
  const executable = resolveGitExecutable(process.platform);
  if (!executable) {
    return { ok: false, kind: 'unavailable', message: 'Git executable is unavailable' };
  }
  const result = execaSync(executable, args, {
    cwd: root,
    encoding: 'utf8',
    env: sanitizeGitEnvironment(),
    extendEnv: false,
    maxBuffer: 20 * 1024 * 1024,
    reject: false,
    stdin: 'ignore',
    stripFinalNewline: false,
    timeout,
  });
  return result.failed ? gitFailure(result) : { ok: true, stdout: result.stdout };
}
