import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot as benchmarkRepositoryRoot } from '../../benchmarks/prompt-route/prompt-route-benchmark-lib.js';
import { repositoryRoot as schemaRepositoryRoot } from '../../contracts/eval-run-schema.js';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import { valueRepositoryRoot } from '../../value/contract/value-contract.js';

test('all evaluation entrypoints resolve the same package.json-backed repository root', () => {
  const packageJson = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8'));
  assert.equal(packageJson.name, 'kyrbis');
  assert.equal(repositoryRoot.endsWith('/'), false, 'root must support lexical parent traversal');
  for (const candidate of [schemaRepositoryRoot, benchmarkRepositoryRoot, valueRepositoryRoot]) {
    assert.equal(candidate, repositoryRoot);
  }
});
