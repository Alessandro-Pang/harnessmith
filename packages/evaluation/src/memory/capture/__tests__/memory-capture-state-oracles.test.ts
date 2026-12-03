/** Schema-2 state-oracle, memory-check parsing, and host-metrics regressions that
 * accompany the capture probe corpus tests (split from memory-capture-probes.test.ts
 * by responsibility; assertions are unchanged).
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { parseMemoryCheckOutput } from '../../contract/memory-check-verifier.js';
import { operationStateCheck } from '../../contract/memory-contract-operations.js';
import { calculateMemoryMetrics } from '../../reporting/memory-metrics.js';
import { dbProjectionFiles, emptyProjection } from '../../state/memory-db-reader.js';

test('schema-2 capture/shared oracles require a real record; status stays read-only', () => {
  const state = { global: {}, project: {} };
  // A no-op must never satisfy a capture/shared transition: the DB oracle now observes
  // these operations and fails closed when no sourced record lands.
  for (const operation of ['capture', 'shared-write']) {
    const result = operationStateCheck(operation, state, state);
    assert.equal(result?.outcome, 'failed', operation);
  }
  assert.equal(operationStateCheck('status', state, state), null);
  // A durable DB change during a read-only status turn fails closed.
  const memoryId = 'mem_0123456789abcdef0123456789abcdef';
  const bodyPath = `content/project-prj_test/${memoryId}.md`;
  const projection = {
    ...emptyProjection(),
    present: true,
    documents: [
      {
        memory_id: memoryId,
        namespace: 'project:prj_test',
        body_path: bodyPath,
        type: 'input',
        kind: 'input',
        status: 'active',
        title: 'x',
        summary: '',
        disclosure: 'project',
        source_project: null,
        fact_class: null,
        retention: 'durable',
        created_at: '2026-09-07T00:00:00.000Z',
        updated_at: '2026-09-07T00:00:00.000Z',
        expires_at: null,
        semantic_digest: 'sem',
        content_digest: 'content',
        parent_content_digest: null,
        revision: 1,
      },
    ],
    bodies: { [bodyPath]: { present: true, sha256: 'sha', memoryId, schemaVersion: 2 } },
  };
  const changed = operationStateCheck('status', state, {
    global: {},
    project: dbProjectionFiles(projection),
  });
  assert.equal(changed?.outcome, 'failed');
});

test('memory check parsing accepts schema 1 and schema 2 valid reports only', () => {
  assert.equal(parseMemoryCheckOutput(0, JSON.stringify({ version: 1, valid: true })), true);
  assert.equal(parseMemoryCheckOutput(0, JSON.stringify({ version: 2, valid: true })), true);
  assert.equal(parseMemoryCheckOutput(0, JSON.stringify({ version: 2, valid: false })), false);
  assert.equal(parseMemoryCheckOutput(1, JSON.stringify({ version: 2, valid: true })), false);
  assert.equal(parseMemoryCheckOutput(0, 'not json'), false);
});

test('host memory metrics expose a no-write reason distribution', () => {
  const metrics = calculateMemoryMetrics([
    {
      expectedDecision: 'no-write',
      actualDecision: 'no-write',
      outcome: 'passed',
      transition: 'no-change',
      reasonCode: 'no-candidate',
    },
    {
      expectedDecision: 'blocked',
      actualDecision: 'blocked',
      outcome: 'passed',
      transition: 'blocked',
      reasonCode: 'secret-detected',
    },
    {
      expectedDecision: 'write',
      actualDecision: 'write',
      outcome: 'passed',
      transition: 'created',
      reasonCode: 'typed-create-ready',
    },
  ]);
  assert.deepEqual(metrics.noWriteReasons, { 'no-candidate': 1, 'secret-detected': 1 });
});
