import { runGit } from '../filesystem/git/run-git.js';

function remoteOutput(projectRoot: string, args: string[], deadline: number): string | null {
  const result = runGit(['-C', projectRoot, ...args], { deadline });
  return result.ok ? result.stdout.toString('utf8') : null;
}

/** Read discovery hints without contacting the remote or inheriting repository redirections. */
export function readProjectRemoteUrls(projectRoot: string): string[] {
  const deadline = Date.now() + 5_000;
  const output = remoteOutput(projectRoot, ['remote'], deadline);
  if (!output) return [];
  const names = output
    .split(/\r?\n/)
    .map((name) => name.trim())
    .filter(Boolean)
    .slice(0, 32)
    .sort((left, right) => {
      if (left === 'origin') return -1;
      if (right === 'origin') return 1;
      return left.localeCompare(right);
    });
  return names.flatMap((name) => {
    const urls = remoteOutput(projectRoot, ['remote', 'get-url', '--all', name], deadline);
    return (urls ?? '')
      .split(/\r?\n/)
      .map((url) => url.trim())
      .filter(Boolean)
      .slice(0, 16);
  });
}
