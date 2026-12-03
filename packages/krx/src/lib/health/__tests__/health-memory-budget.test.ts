import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { bulkSeedDocuments, storageFixture } from '../../../__tests__/helpers/memory-storage.js';
import { memoryHealth } from '../health-memory.js';

/**
 * `memoryHealth` delegates to `storageCheck`, so a store one row beyond the
 * 10 000-row check budget must fail closed (status `failed`) instead of the
 * previous fake `passed`: both a healthy 10 001-document store (incomplete
 * coverage) and a store whose last body is missing must be reported unhealthy.
 */
function seedBeyondBudget(fixture: ReturnType<typeof storageFixture>) {
  return bulkSeedDocuments(fixture, 10_001, (index) =>
    index === 0 ? { status: 'active' } : { status: 'archived' },
  );
}

test('memoryHealth fails closed on an exhausted check budget (10001 healthy documents)', {
  timeout: 120_000,
}, () => {
  const fixture = storageFixture();
  seedBeyondBudget(fixture);
  const check = memoryHealth('project-memory', fixture.memoryRoot);
  assert.equal(check.status, 'failed');
  assert.ok(
    check.details?.some((detail) => /incomplete/i.test(detail) && /10000\/10001/u.test(detail)),
    'the exhausted budget must be disclosed, not masked as healthy',
  );
});

test('memoryHealth does not fake passed when the last (10001st) body is missing', {
  timeout: 120_000,
}, () => {
  const fixture = storageFixture();
  const inputs = seedBeyondBudget(fixture);
  const last = inputs[10_000];
  assert.ok(last);
  rmSync(join(fixture.memoryRoot, last.metadata.bodyPath));
  const check = memoryHealth('project-memory', fixture.memoryRoot);
  assert.equal(check.status, 'failed');
  assert.ok(
    check.details?.some((detail) => /incomplete/i.test(detail) && /10000\/10001/u.test(detail)),
  );
});
