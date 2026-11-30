import assert from 'node:assert/strict';
import { test } from 'vitest';
import { toPosixPath } from '../../support/portable-path.js';

test('evidence and contract paths use POSIX separators on every host', () => {
  assert.equal(toPosixPath('memory/run-1/run.json'), 'memory/run-1/run.json');
  assert.equal(toPosixPath('memory\\run-1\\run.json'), 'memory/run-1/run.json');
});
