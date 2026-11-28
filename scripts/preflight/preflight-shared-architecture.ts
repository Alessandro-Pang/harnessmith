import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openSources } from './preflight-architecture.js';
import { isWithin, moduleSpecifiers } from './preflight-architecture-ast.js';

type Check = (condition: unknown, message: string) => void;

/** The shared package owns leaf primitives and must not depend on either consuming package. */
export function checkSharedPackageImports(sourceRoot: string, check: Check): void {
  const { relativePaths, sources } = openSources(sourceRoot, ['**/*.ts']);
  if (relativePaths.length === 0) {
    check(false, `${sourceRoot}: shared package check found no sources`);
    return;
  }
  let failures = 0;
  for (const relativePath of relativePaths) {
    const source = sources.get(relativePath);
    if (!source) {
      failures += 1;
      check(false, `${relativePath}: TypeScript could not parse shared package source`);
      continue;
    }
    for (const specifier of moduleSpecifiers(source)) {
      if (
        specifier === '@harnessmith/cli' ||
        specifier.startsWith('@harnessmith/cli/') ||
        specifier === '@harnessmith/harness' ||
        specifier.startsWith('@harnessmith/harness/')
      ) {
        failures += 1;
        check(
          false,
          `${relativePath}: shared package must not depend on CLI or Harness: ${specifier}`,
        );
      }
      if (!specifier.startsWith('.')) continue;
      const target = resolve(dirname(join(sourceRoot, relativePath)), specifier);
      if (isWithin(sourceRoot, target)) continue;
      failures += 1;
      check(
        false,
        `${relativePath}: shared package must not import outside its source root: ${specifier}`,
      );
    }
  }
  if (failures === 0) check(true, 'Shared package imports remain host-neutral and self-contained');
}

/** Reject manifest-only cycles even when no source import exposes them to the AST scan. */
export function checkSharedPackageManifest(manifestPath: string, check: Check): void {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  let failures = 0;
  for (const field of [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ]) {
    const dependencies = manifest[field];
    if (!dependencies || typeof dependencies !== 'object' || Array.isArray(dependencies)) continue;
    for (const name of ['@harnessmith/cli', '@harnessmith/harness']) {
      if (!Object.hasOwn(dependencies, name)) continue;
      failures += 1;
      check(false, `${manifestPath}: shared package has reverse dependency ${field}.${name}`);
    }
  }
  if (failures === 0) check(true, 'Shared package manifest has no reverse workspace dependencies');
}
