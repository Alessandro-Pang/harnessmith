import assert from 'node:assert/strict';
import { test } from 'vitest';
import { storageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { bodySemanticDigest } from '../../storage/memory-digest.js';
import { documentBodyPath, newMemoryId } from '../../storage/memory-identity.js';
import { withStorageRead, withStorageTransaction } from '../../storage/storage-transaction.js';
import { writeValidatedDocument } from '../../storage/write/write-validated.js';
import { offerHandoffs, resolveClaimableHandoff } from '../handoff-offer.js';

/**
 * The 256-row window must never hide a resolution target: workstream/generation
 * resolution queries the identity first, and any window truncation is
 * observable instead of a silent partial result.
 */

const older = '2026-01-01T00:00:00.000Z';

function seedHandoff(
  fixture: ReturnType<typeof storageFixture>,
  session: string,
  generation: number,
  updatedAt?: string,
): string {
  const memoryId = newMemoryId();
  const sessionId = generation === 1 ? session : `${session}--g${generation}`;
  const body = `# Recovery ${session}\n\nWindow fixture body.\n`;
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
          status: 'active',
          title: 'Window handoff',
          summary: 'Window fixture',
          namespace: scope.namespace,
          disclosure: 'project',
          relevance: { paths: [], workstreams: [session], sessions: [sessionId] },
          retention: 'workstream',
          sourceRefs: ['test:window-fixture'],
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

/** 256 recent filler workstreams plus one older target beyond the window. */
function seedBeyondWindow(fixture: ReturnType<typeof storageFixture>): {
  targetSession: string;
  targetMemoryId: string;
} {
  for (let index = 0; index < 256; index += 1) {
    seedHandoff(fixture, `ws-filler-${String(index).padStart(3, '0')}`, 1);
  }
  const targetSession = 'ws-target-beyond-window';
  const targetMemoryId = seedHandoff(fixture, targetSession, 1, older);
  return { targetSession, targetMemoryId };
}

test('resolveClaimableHandoff finds the 257th active handoff by workstream identity', () => {
  const fixture = storageFixture();
  const { targetSession, targetMemoryId } = seedBeyondWindow(fixture);
  const row = withStorageRead(fixture.runtime, fixture.projectRoot, (db, scope) =>
    resolveClaimableHandoff(db, scope.namespace, targetSession, 1),
  );
  assert.equal(row.memory_id, targetMemoryId);
});

test('a session-scoped offer finds its target beyond the global 256 window', () => {
  const fixture = storageFixture();
  const { targetSession, targetMemoryId } = seedBeyondWindow(fixture);
  const report = withStorageRead(fixture.runtime, fixture.projectRoot, (db, scope) =>
    offerHandoffs(db, scope.namespace, new Date().toISOString(), { session: targetSession }),
  );
  assert.equal(report.offers.length, 1);
  assert.equal(report.offers[0]?.memoryId, targetMemoryId);
  assert.equal(report.offers[0]?.sessionBase, targetSession);
});

test('an unscoped offer reports truncation instead of a silent partial window', () => {
  const fixture = storageFixture();
  seedBeyondWindow(fixture);
  assert.throws(
    () =>
      withStorageRead(fixture.runtime, fixture.projectRoot, (db, scope) =>
        offerHandoffs(db, scope.namespace, new Date().toISOString()),
      ),
    /truncated.*256|256.*truncated/i,
  );
});

test('a targeted candidate window at its cap fails closed instead of guessing uniqueness', () => {
  const fixture = storageFixture();
  const session = 'ws-crowded-workstream';
  // 257 generations of one workstream: the targeted candidate query hits its
  // 256-row cap, so uniqueness/completeness cannot be proven.
  for (let generation = 1; generation <= 257; generation += 1) {
    seedHandoff(fixture, session, generation);
  }
  assert.throws(
    () =>
      withStorageRead(fixture.runtime, fixture.projectRoot, (db, scope) =>
        resolveClaimableHandoff(db, scope.namespace, session, 1),
      ),
    /budget|truncated/i,
  );
});
