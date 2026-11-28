import { dirname } from 'node:path';
import { whichCommandSync } from 'which-command';

export type GitExecutableResolver = (
  command: string,
  options: { cwd: string },
) => string | undefined;

export function resolveGitExecutable(
  platform: NodeJS.Platform,
  resolver: GitExecutableResolver = whichCommandSync,
): string | undefined {
  if (platform !== 'win32') return 'git';
  return resolver('git', { cwd: dirname(process.execPath) });
}
