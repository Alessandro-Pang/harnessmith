import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createDigestBudget,
  digestBudgetDefaults,
  digestPath,
} from '@harnessmith/shared/filesystem/digest';
import { onTestFinished, test } from 'vitest';

test('digest covers missing roots, symlinks, exclusions, and shared budgets', () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-shared-digest-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'keep.txt'), 'keep\n');
  writeFileSync(join(root, 'skip.txt'), 'skip\n');
  symlinkSync('keep.txt', join(root, 'link.txt'));

  assert.equal(digestPath(join(root, 'missing')), null);
  const complete = digestPath(root);
  const excluded = digestPath(root, { exclude: (path) => path === 'skip.txt' });
  assert.match(complete ?? '', /^[a-f0-9]{64}$/);
  assert.match(excluded ?? '', /^[a-f0-9]{64}$/);
  assert.notEqual(complete, excluded);
  assert.equal(digestBudgetDefaults.maxEntries, 100_000);
  assert.equal(createDigestBudget({ maxEntries: 2 }).maxEntries, 2);
});

test('digest rejects a root escaping its authorized root', () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-shared-digest-root-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'file.txt'), 'content');

  assert.throws(() => digestPath(root, { authorizedRoot: join(root, 'child') }), /authorized root/);
});
