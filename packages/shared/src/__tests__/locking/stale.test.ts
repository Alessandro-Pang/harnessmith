import assert from 'node:assert/strict';
import { lockStaleMilliseconds } from '@harnessmith/shared/locking/stale';
import { test } from 'vitest';

test('all lock consumers share the fifteen-minute stale window', () => {
  assert.equal(lockStaleMilliseconds, 15 * 60_000);
});
