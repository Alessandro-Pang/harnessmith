import assert from 'node:assert/strict';
import { errorMessage } from '@harnessmith/shared/errors/error-message';
import { test } from 'vitest';

test('errorMessage preserves Error messages and stringifies unknown values', () => {
  assert.equal(errorMessage(new Error('failure')), 'failure');
  assert.equal(errorMessage('failure'), 'failure');
});
