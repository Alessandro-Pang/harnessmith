import { realpathSync } from 'node:fs';
import { delimiter, isAbsolute, normalize } from 'node:path';
import { repositoryRoot } from './repository-root.js';

function pathForms(path: string): string[] {
  const forms = [normalize(path).replace(/(.)\/+$/u, '$1')];
  try {
    forms.push(realpathSync(path));
  } catch {
    // A missing entry has no other form to compare.
  }
  return forms;
}

function inside(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

/**
 * Compose the Host search path from the given entries, dropping every entry inside the
 * evaluator repository: pnpm prepends `<repository>/node_modules/.bin`, which would reveal
 * the repository holding the pass and forbidden criteria to the Host under test.
 */
export function hostSearchPath(
  entries: ReadonlyArray<string | undefined>,
  repository: string = repositoryRoot,
): string {
  const roots = pathForms(repository);
  return entries
    .flatMap((entry) => (entry ? entry.split(delimiter) : []))
    .filter((entry) => {
      if (!entry) return false;
      if (!isAbsolute(entry)) return true;
      return !pathForms(entry).some((form) => roots.some((root) => inside(form, root)));
    })
    .join(delimiter);
}
