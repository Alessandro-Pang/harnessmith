import { readdirSync } from 'node:fs';
import { relative } from 'node:path';

type Check = (condition: unknown, message: string) => void;

/** Reject responsibility-specific source files re-accumulating in a flat domain root. */
export function checkNoFlatSourceFiles(
  repositoryRoot: string,
  directory: string,
  check: Check,
  extensions: readonly string[] = ['.ts'],
): void {
  const flat = readdirSync(directory, { withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && extensions.some((extension) => entry.name.endsWith(extension)),
    )
    .map((entry) => entry.name)
    .sort();
  for (const name of flat) {
    check(
      false,
      `${relative(repositoryRoot, directory)}: flat source file must move into a responsibility directory: ${name}`,
    );
  }
  if (flat.length === 0) {
    check(true, `${relative(repositoryRoot, directory)} contains only responsibility directories`);
  }
}
