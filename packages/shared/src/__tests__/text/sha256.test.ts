import assert from 'node:assert/strict';
import { sha256Hex, sha256Prefixed } from '@harnessmith/shared/text/sha256';
import { test } from 'vitest';

test('SHA-256 helpers preserve raw and prefixed digest contracts', () => {
  const hex = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.equal(sha256Hex('abc'), hex);
  assert.equal(sha256Prefixed('abc'), `sha256:${hex}`);
});
