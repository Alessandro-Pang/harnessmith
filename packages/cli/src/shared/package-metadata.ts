import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPackageRoot } from '@harnessmith/shared/package/root';

/**
 * Walk up from this module until the published distribution manifest is found. Workspace
 * manifests (for example `@harnessmith/cli`) do not identify the distribution root; only the
 * `harnessmith` package that ships `template/skills/agent-harness` does.
 */
function resolvePackageRoot(start: string): string {
  const root = findPackageRoot(
    start,
    (candidate, manifest) =>
      manifest.name === 'harnessmith' &&
      existsSync(join(candidate, 'template', 'skills', 'agent-harness')),
  );
  if (!root) throw new Error('Unable to locate Harnessmith package root');
  return root;
}

/** Single owner of the distribution root, its template locations, and the package manifest. */
const packageRoot = resolvePackageRoot(dirname(fileURLToPath(import.meta.url)));
const packageManifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
  name: string;
  version: string;
};
/** Distribution content root (`template/`, `bin/`, `dist/`); identical to the package root. */
export const templateRoot = packageRoot;
export const harnessTemplateRoot = join(packageRoot, 'template', 'skills', 'agent-harness');
export const packageVersion: string = packageManifest.version;
