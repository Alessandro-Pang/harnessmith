import assert from 'node:assert/strict';
import { test } from 'vitest';
import { capturedIo } from '../../../../__tests__/helpers/harness.js';
import { storageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { bodySemanticDigest } from '../../storage/memory-digest.js';
import { documentBodyPath, newMemoryId } from '../../storage/memory-identity.js';
import { withStorageRead, withStorageTransaction } from '../../storage/storage-transaction.js';
import { writeValidatedDocument } from '../../storage/write/write-validated.js';
import { captureHandoffStorage } from '../handoff-store.js';

/**
 * The writer resolves workstream generations by identity, never through the
 * global 256-row update window: a target older than the 256 most recently
 * updated handoffs is still updated in place, closed generations still advance
 * the generation counter, and a candidate set at the budget fails closed
 * instead of creating a duplicate active generation.
 */

const older = '2026-01-01T00:00:00.000Z';

function seedHandoff(
  fixture: ReturnType<typeof storageFixture>,
  session: string,
  generation: number,
  updatedAt?: string,
  status: 'active' | 'complete' = 'active',
): string {
  const memoryId = newMemoryId();
  const sessionId = generation === 1 ? session : `${session}--g${generation}`;
  const body = `# Recovery ${session}\n\nWrite-window fixture body.\n`;
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, scope, now }) => {
    const stamp = updatedAt ?? now;
    writeValidatedDocument(
      root,
      db,
      {
        metadata: {
          schemaVersion: 2,
          memoryId,
          type: 'handoff',
          kind: 'episode',
          status,
          title: 'Write-window handoff',
          summary: 'Write-window fixture',
          namespace: scope.namespace,
          disclosure: 'project',
          relevance: { paths: [], workstreams: [session], sessions: [sessionId] },
          retention: 'workstream',
          sourceRefs: ['test:write-window-fixture'],
          createdAt: stamp,
          updatedAt: stamp,
          bodyPath: documentBodyPath(scope.namespace, memoryId),
          semanticDigest: bodySemanticDigest('episode', body),
        },
        body,
        writer: 'project',
      },
      { now },
    );
  });
  return memoryId;
}

function captureOptions(session: string) {
  return {
    session,
    title: 'Recovery',
    objective: 'Continue',
    completed: 'Setup',
    next: 'Next step',
    reason: 'manual' as const,
  };
}

/** 256 recent filler workstreams newer than the old target. */
function seedFillers(fixture: ReturnType<typeof storageFixture>): void {
  for (let index = 0; index < 256; index += 1) {
    seedHandoff(fixture, `ws-filler-${String(index).padStart(3, '0')}`, 1);
  }
}

interface WorkstreamRow {
  memory_id: string;
  status: string;
  relevance_workstreams: string;
}

function workstreamRows(
  fixture: ReturnType<typeof storageFixture>,
  session: string,
): WorkstreamRow[] {
  const rows = withStorageRead(
    fixture.runtime,
    fixture.projectRoot,
    (db, scope) =>
      db
        .prepare(
          `SELECT memory_id, status, relevance_workstreams FROM memory_documents
         WHERE namespace = ? AND type = 'handoff' LIMIT 1024`,
        )
        .all(scope.namespace) as unknown as WorkstreamRow[],
  );
  return rows.filter((row) => {
    const parsed: unknown = JSON.parse(row.relevance_workstreams);
    return Array.isArray(parsed) && parsed.includes(session);
  });
}

test('an active generation beyond the global 256 window is updated, not duplicated', () => {
  const fixture = storageFixture();
  const targetSession = 'ws-target-beyond-window';
  const targetMemoryId = seedHandoff(fixture, targetSession, 1, older);
  seedFillers(fixture);

  const result = captureHandoffStorage(
    fixture.runtime,
    fixture.projectRoot,
    captureOptions(targetSession),
    capturedIo(),
  );
  assert.equal(result.action, 'updated');
  assert.equal(result.handoffGeneration, 1);
  assert.equal(result.memoryId, targetMemoryId);
  const rows = workstreamRows(fixture, targetSession);
  assert.equal(rows.length, 1, 'the workstream must keep exactly one active generation');
  assert.equal(rows[0]?.status, 'active');
});

test('replaying an old workstream advances past closed generations hidden by the window', () => {
  const fixture = storageFixture();
  const targetSession = 'ws-old-closed-workstream';
  const closedId = seedHandoff(fixture, targetSession, 1, older);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    db.prepare("UPDATE memory_documents SET status = 'complete' WHERE memory_id = ?").run(closedId);
  });
  seedFillers(fixture);

  const result = captureHandoffStorage(
    fixture.runtime,
    fixture.projectRoot,
    captureOptions(targetSession),
    capturedIo(),
  );
  assert.equal(result.action, 'created');
  assert.equal(result.handoffGeneration, 2);
  assert.equal(result.sessionId, `${targetSession}--g2`);
  assert.equal(workstreamRows(fixture, targetSession).length, 2);
});

test('a workstream candidate set at the 256 budget fails closed instead of duplicating', () => {
  const fixture = storageFixture();
  const session = 'ws-crowded-workstream';
  for (let generation = 1; generation <= 256; generation += 1) {
    seedHandoff(fixture, session, generation, undefined, 'complete');
  }
  // The only active generation is the oldest row: a global update window would
  // hide it and silently create a second active generation 257.
  seedHandoff(fixture, session, 257, older, 'active');

  assert.throws(
    () =>
      captureHandoffStorage(
        fixture.runtime,
        fixture.projectRoot,
        captureOptions(session),
        capturedIo(),
      ),
    /budget|truncated/i,
  );
  assert.equal(workstreamRows(fixture, session).length, 257, 'no duplicate generation is written');
});
