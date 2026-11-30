import { runGit } from '../../filesystem/git/run-git.js';

export function backupGit(
  args: string[],
  deadline: number,
  env: NodeJS.ProcessEnv,
  hooksPath: string,
): string {
  const result = runGit(
    ['-c', `core.hooksPath=${hooksPath}`, '-c', 'core.autocrlf=false', ...args],
    { deadline, env },
  );
  if (!result.ok) {
    throw result.kind === 'not-repository'
      ? new Error(`Git backup command failed: ${result.stderr.toString('utf8').trim()}`)
      : result.error;
  }
  return result.stdout.toString('utf8').trim();
}
