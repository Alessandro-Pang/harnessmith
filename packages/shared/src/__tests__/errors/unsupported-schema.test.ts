import assert from 'node:assert/strict';
import {
  isUnsupportedSchemaError,
  UnsupportedSchemaError,
  unsupportedSchemaNextAction,
} from '@kyrbis/shared/errors/unsupported-schema';
import { test } from 'vitest';

test('unsupported-schema payload is the stable five-field fail-closed contract', () => {
  const error = new UnsupportedSchemaError('Task ledger', 3, 4);
  assert.equal(error.reasonCode, 'unsupported-schema');
  assert.deepEqual(error.payload(), {
    artifact: 'Task ledger',
    foundVersion: 3,
    expectedVersion: 4,
    reasonCode: 'unsupported-schema',
    nextAction: unsupportedSchemaNextAction,
  });
  assert.deepEqual(Object.keys(error.payload()).sort(), [
    'artifact',
    'expectedVersion',
    'foundVersion',
    'nextAction',
    'reasonCode',
  ]);
});

test('unsupported-schema keeps a caller-supplied nextAction and unknown foundVersion', () => {
  const error = new UnsupportedSchemaError('Memory root layout', 'legacy-markdown', 2, 'recreate');
  assert.equal(error.payload().nextAction, 'recreate');
  assert.equal(error.payload().foundVersion, 'legacy-markdown');
  assert.ok(isUnsupportedSchemaError(error));
  assert.ok(!isUnsupportedSchemaError(new Error('unsupported-schema')));
  assert.ok(!isUnsupportedSchemaError(undefined));
});

test('the message never claims an automatic repair and names the artifact', () => {
  const error = new UnsupportedSchemaError('Sync base', 1, 2);
  assert.match(error.message, /Sync base/);
  assert.doesNotMatch(error.message, /migrat|repair|convert|upgrad/i);
});
