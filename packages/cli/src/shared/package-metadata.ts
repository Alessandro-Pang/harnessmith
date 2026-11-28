import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Walk up from this module until the published distribution manifest is found. Workspace
 * manifests (for example `@harnessmith/cli`) do not identify the distribution root; only the
 * `harnessmith` package that ships `template/skills/agent-harness` does.
 */
function resolvePackageRoot(start: string): string {
  let current = resolve(start);
  for (;;) {
    try {
      const manifest = JSON.parse(readFileSync(join(current, 'package.json'), 'utf8')) as {
        name?: string;
      };
      if (
        manifest.name === 'harnessmith' &&
        existsSync(join(current, 'template', 'skills', 'agent-harness'))
      )
        return current;
    } catch {
      // Missing or malformed manifests do not identify the distribution root.
    }
    const parent = dirname(current);
    if (parent === current) throw new Error('Unable to locate Harnessmith package root');
    current = parent;
  }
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
