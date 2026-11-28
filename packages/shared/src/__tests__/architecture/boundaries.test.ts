import assert from 'node:assert/strict';
import { globSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';

const root = join(import.meta.dirname, '..', '..', '..', '..', '..');

test('shared package is private and exposes only concrete source subpaths', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'packages/shared/package.json'), 'utf8')) as {
    name?: string;
    private?: boolean;
    exports?: Record<string, unknown>;
  };

  assert.equal(manifest.name, '@harnessmith/shared');
  assert.equal(manifest.private, true);
  assert.ok(manifest.exports?.['./*']);
  assert.equal(manifest.exports?.['.'], undefined);
});

test('shared source root contains responsibility directories instead of flat modules', () => {
  const sourceRoot = join(root, 'packages/shared/src');
  const flatModules = readdirSync(sourceRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => entry.name);

  assert.deepEqual(flatModules, []);
});

test('CLI and Harness use concrete shared subpaths without re-exporting them', () => {
  const violations: string[] = [];
  for (const packageName of ['cli', 'harness']) {
    const packageRoot = join(root, 'packages', packageName, 'src');
    for (const path of globSync('**/*.ts', { cwd: packageRoot })) {
      const content = readFileSync(join(packageRoot, path), 'utf8');
      const id = `${packageName}/${path}`;
      if (content.includes("from '@harnessmith/shared'")) {
        violations.push(`${id}: uses the shared root instead of a concrete subpath`);
      }
      if (
        /export\s+(?:type\s+)?(?:\{[\s\S]*?\}|\*)\s+from\s+['"]@harnessmith\/shared\//.test(content)
      ) {
        violations.push(`${id}: re-exports a shared module`);
      }
      if (
        [
          'shared-package.test.ts',
          'single-source-alignment.test.ts',
          'safe-path-alignment.test.ts',
        ].some((name) => path.endsWith(name))
      ) {
        violations.push(`${id}: keeps a shared implementation test outside packages/shared`);
      }
    }
  }

  assert.deepEqual(violations, []);
});
