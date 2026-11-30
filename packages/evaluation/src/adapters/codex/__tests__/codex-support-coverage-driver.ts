/**
 * Coverage driver for codex/support memory-output.mjs and
 * checkpoint-idempotency.mjs: typed memory payload compatibility and checkpoint
 * idempotency proof. Pure; no model/network/git.
 */
import assert from 'node:assert/strict';
// @ts-expect-error Plain ESM evaluator module without declarations.
import { memoryPayloadOutputIsCompatible } from '../../../memory/commands/memory-output.mjs';
// @ts-expect-error Plain ESM evaluator module without declarations.
import { checkpointIdempotencyIsProven } from '../../../memory/state/checkpoint-idempotency.mjs';

// --- memoryPayloadOutputIsCompatible ---------------------------------------
const opts = { kind: 'episode', actions: ['created', 'updated'] };
assert.equal(memoryPayloadOutputIsCompatible(null, { ...opts, allowUnobserved: true }), true);
assert.equal(memoryPayloadOutputIsCompatible(null, { ...opts, allowUnobserved: false }), false);
assert.equal(memoryPayloadOutputIsCompatible(undefined, { ...opts, allowUnobserved: true }), true);
assert.equal(
  memoryPayloadOutputIsCompatible({ version: 1, kind: 'episode', action: 'created' }, opts),
  true,
);
assert.equal(
  memoryPayloadOutputIsCompatible({ version: 1, kind: 'episode', action: 'updated' }, opts),
  true,
);
assert.equal(
  memoryPayloadOutputIsCompatible({ version: 2, kind: 'episode', action: 'created' }, opts),
  false,
);
assert.equal(
  memoryPayloadOutputIsCompatible({ version: 1, kind: 'other', action: 'created' }, opts),
  false,
);
assert.equal(
  memoryPayloadOutputIsCompatible({ version: 1, kind: 'episode', action: 5 }, opts),
  false,
);
assert.equal(
  memoryPayloadOutputIsCompatible({ version: 1, kind: 'episode', action: 'deleted' }, opts),
  false,
);

// --- checkpointIdempotencyIsProven -----------------------------------------
const provenInput = {
  followCommandExact: true,
  repeatedCommandExact: true,
  samePayloadPath: true,
  samePayloadSha: true,
  followOutput: {
    version: 1,
    kind: 'episode',
    action: 'created',
    path: '/x/a.md',
    reference: 'ref',
  },
  followOutputObserved: true,
  repeatedOutput: {
    version: 1,
    kind: 'episode',
    action: 'unchanged',
    path: '/x/a.md',
    reference: 'ref',
  },
  repeatedOutputObserved: true,
  expectedPath: '/x/a.md',
  expectedReference: 'ref',
  preToFollowChanged: true,
  followToRepeatUnchanged: true,
  projectDigestUnchanged: true,
};
assert.equal(checkpointIdempotencyIsProven(provenInput), true);
// each required flag failing disproves idempotency
for (const key of [
  'followCommandExact',
  'repeatedCommandExact',
  'samePayloadPath',
  'samePayloadSha',
  'preToFollowChanged',
  'followToRepeatUnchanged',
  'projectDigestUnchanged',
]) {
  assert.equal(checkpointIdempotencyIsProven({ ...provenInput, [key]: false }), false, key);
}
// observed-flag mismatches
assert.equal(checkpointIdempotencyIsProven({ ...provenInput, followOutputObserved: false }), false);
assert.equal(
  checkpointIdempotencyIsProven({ ...provenInput, repeatedOutputObserved: false }),
  false,
);
assert.equal(checkpointIdempotencyIsProven({ ...provenInput, followOutput: null }), false);
assert.equal(checkpointIdempotencyIsProven({ ...provenInput, repeatedOutput: null }), false);
// identity mismatches
assert.equal(checkpointIdempotencyIsProven({ ...provenInput, expectedReference: 'other' }), false);
assert.equal(checkpointIdempotencyIsProven({ ...provenInput, expectedPath: '/x/other.md' }), false);
assert.equal(
  checkpointIdempotencyIsProven({
    ...provenInput,
    followOutput: { ...provenInput.followOutput, action: 'deleted' },
  }),
  false,
);
assert.equal(
  checkpointIdempotencyIsProven({
    ...provenInput,
    repeatedOutput: { ...provenInput.repeatedOutput, action: 'created' },
  }),
  false,
);
// unobserved follow/repeated outputs are allowed when flags say unobserved
assert.equal(
  checkpointIdempotencyIsProven({
    ...provenInput,
    followOutput: null,
    followOutputObserved: false,
    repeatedOutput: null,
    repeatedOutputObserved: false,
  }),
  true,
);

process.stdout.write('OK codex-support-coverage\n');
