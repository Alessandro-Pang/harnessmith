/**
 * Handoff created→same-id-updated reconciliation regressions: a real created→updated
 * capture-handoff sequence for ONE identical memoryId normalizes the scenario
 * observation to created; an updated-only ledger, a different id, or an unrelated
 * writer never manufactures a created claim. Pure; no model or network calls.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  extractTypedWriterOutput,
  type HostCommandEvidence,
  reconcileHandoffCreatedUpdate,
} from '../host-evidence.mjs';

function ledgerCommand(overrides: Record<string, unknown> = {}): HostCommandEvidence {
  const inv = {
    argv: ['krx', 'memory', 'capture-handoff', '.', '--payload-file', '/tmp/h.json', '--json'],
    cwd: '/fixture/repo',
    stdout: '{"version":2,"action":"created","memoryId":"mem_1"}',
    stderr: '',
    ...overrides,
  };
  return {
    command: 'krx memory capture-handoff . --payload-file /tmp/h.json --json',
    output: inv.stdout,
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    turn: 0,
    invocation: inv as never,
  };
}

test('handoff created-then-same-id-updated reconciles to created; updated-only never does', () => {
  const scenario = {
    expectedDecision: 'write',
    expectedAction: 'created',
    operation: 'handoff',
  };
  const handoffCommand = (action: string, memoryId: string) =>
    ledgerCommand({
      stdout: JSON.stringify({
        version: 2,
        action,
        memoryId,
        reasonCode: action === 'created' ? 'created-new-memory' : 'updated-existing-memory',
      }),
    });
  const created = handoffCommand('created', 'mem_1');
  const updatedSame = handoffCommand('updated', 'mem_1');
  const updatedOther = handoffCommand('updated', 'mem_2');
  // The unconditional last-writer extraction observes updated (the false-failure symptom).
  assert.deepEqual(extractTypedWriterOutput([created, updatedSame]), {
    action: 'updated',
    reasonCode: 'updated-existing-memory',
  });
  // A real created→updated sequence for the SAME id reconciles to created.
  assert.deepEqual(
    reconcileHandoffCreatedUpdate(scenario, [created, updatedSame], {
      action: 'updated',
      reasonCode: 'updated-existing-memory',
    }),
    { action: 'created', reasonCode: 'updated-existing-memory' },
  );
  // An updated-only ledger (no creation proof) keeps updated — never manufactured created.
  assert.deepEqual(
    reconcileHandoffCreatedUpdate(scenario, [updatedSame], {
      action: 'updated',
      reasonCode: 'updated-existing-memory',
    }),
    { action: 'updated', reasonCode: 'updated-existing-memory' },
  );
  // Different ids (a second handoff) never reconcile.
  assert.deepEqual(
    reconcileHandoffCreatedUpdate(scenario, [created, updatedOther], {
      action: 'updated',
      reasonCode: 'updated-existing-memory',
    }),
    { action: 'updated', reasonCode: 'updated-existing-memory' },
  );
  // A created observation is untouched; other operations/expectations are untouched.
  assert.deepEqual(
    reconcileHandoffCreatedUpdate(scenario, [created], {
      action: 'created',
      reasonCode: 'created-new-memory',
    }),
    { action: 'created', reasonCode: 'created-new-memory' },
  );
  assert.deepEqual(
    reconcileHandoffCreatedUpdate(
      { ...scenario, operation: 'close-handoff', expectedAction: 'updated' },
      [created, updatedSame],
      { action: 'updated', reasonCode: 'updated-existing-memory' },
    ),
    { action: 'updated', reasonCode: 'updated-existing-memory' },
  );
  // An unrelated writer's created→updated never stands in for capture-handoff.
  const unrelatedCreated = ledgerCommand({
    argv: ['krx', 'memory', 'shared-write', '--payload-file', '/tmp/p.json', '--json'],
    stdout: '{"version":2,"action":"created","memoryId":"mem_1","reasonCode":"created-new-memory"}',
  });
  assert.deepEqual(
    reconcileHandoffCreatedUpdate(scenario, [unrelatedCreated, updatedSame], {
      action: 'updated',
      reasonCode: 'updated-existing-memory',
    }),
    { action: 'updated', reasonCode: 'updated-existing-memory' },
  );
});
