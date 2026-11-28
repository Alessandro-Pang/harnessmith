import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicWrite } from '@harnessmith/shared/filesystem/atomic-write';
import { onTestFinished, test } from 'vitest';

test('atomicWrite creates parent directories and publishes complete UTF-8 content', () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-shared-atomic-write-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, 'nested', 'file.txt');

  atomicWrite(target, 'content\n');
  assert.equal(readFileSync(target, 'utf8'), 'content\n');
});
