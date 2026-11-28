import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findPackageRoot } from '@kyrbis/shared/package/root';
import { onTestFinished, test } from 'vitest';

test('package root walker applies the caller predicate from nested directories', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-shared-package-root-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const nested = join(root, 'dist', 'nested');
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'kyrbis' }));

  assert.equal(
    findPackageRoot(nested, (_root, manifest) => manifest.name === 'kyrbis'),
    root,
  );
  assert.equal(
    findPackageRoot(nested, () => false),
    null,
  );
});
