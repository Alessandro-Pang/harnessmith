import { createProjectGitBudget, projectGit } from '../project/project-git.js';

/** Read discovery hints without contacting the remote or inheriting repository redirections. */
export function readProjectRemoteUrls(projectRoot: string): string[] {
  const budget = createProjectGitBudget({});
  const output = projectGit(projectRoot, ['remote'], budget);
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
    const urls = projectGit(projectRoot, ['remote', 'get-url', '--all', name], budget);
    return (urls ?? '')
      .split(/\r?\n/)
      .map((url) => url.trim())
      .filter(Boolean)
      .slice(0, 16);
  });
}
