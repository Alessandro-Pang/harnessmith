import assert from 'node:assert/strict';
import { containsHighConfidenceSecret } from '@harnessmith/shared/security/high-confidence-secret';
import { test } from 'vitest';

test.each([
  '-----BEGIN ENCRYPTED PRIVATE KEY-----',
  '-----BEGIN DSA PRIVATE KEY-----',
  '-----BEGIN PGP PRIVATE KEY BLOCK-----',
])('secret detection recognizes private-key envelope %s', (value) => {
  assert.equal(containsHighConfidenceSecret(value), true);
});

test('secret detection accepts ordinary documentation', () => {
  assert.equal(containsHighConfidenceSecret('ordinary documentation'), false);
});
