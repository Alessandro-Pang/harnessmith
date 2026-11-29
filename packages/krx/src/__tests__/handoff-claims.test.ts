import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  acceptHandoff,
  ackHandoff,
  HandoffClaimError,
  newClaimId,
  offerHandoffs,
  readHandoffClaimRow,
  releaseHandoff,
} from '../lib/memory/handoff/handoff-claims.js';
import { bodySemanticDigest } from '../lib/memory/storage/memory-digest.js';
import { documentBodyPath, newMemoryId } from '../lib/memory/storage/memory-identity.js';
import { countRows } from '../lib/memory/storage/storage-db.js';
import {
  initializeProjectStorage,
  resolveStorageScope,
  withStorageRead,
  withStorageTransaction,
} from '../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../lib/memory/storage/write-validated.js';
import { type StorageFixture, storageFixture } from './helpers/memory-storage.js';

const sessionBase = 'host-thread-42';
const ownerA = 'session-owner-a';
const ownerB = 'session-owner-b';
const bodyText = '# Recovery\n\nOnly the owning session may read this narrative.\n';

function seedHandoff(
  fixture: StorageFixture,
  {
    session = sessionBase,
    generation = 1,
    status = 'active',
    body = bodyText,
  }: { session?: string; generation?: number; status?: 'active' | 'blocked'; body?: string } = {},
): string {
  const memoryId = newMemoryId();
  const sessionId = generation === 1 ? session : `${session}--g${generation}`;
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, scope, now }) => {
    const outcome = writeValidatedDocument(
      root,
      db,
      {
        metadata: {
          schemaVersion: 2,
          memoryId,
          type: 'handoff',
          kind: 'episode',
          status,
          title: 'Claimable handoff',
          summary: 'Claim fixture',
          namespace: scope.namespace,
          disclosure: 'project',
          relevance: { paths: [], workstreams: [session], sessions: [sessionId] },
          retention: 'workstream',
          sourceRefs: ['test:claim-fixture'],
          createdAt: now,
          updatedAt: now,
          bodyPath: documentBodyPath(scope.namespace, memoryId),
          semanticDigest: bodySemanticDigest('episode', body),
        },
        body,
        writer: 'project',
      },
      { now },
    );
    assert.equal(outcome.status, 'committed');
  });
  return memoryId;
}

function accept(fixture: StorageFixture, owner: string, claimId?: string, generation = 1) {
  return withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, scope, now }) =>
    acceptHandoff(
      root,
      db,
      scope.namespace,
      { session: sessionBase, generation, owner, ...(claimId === undefined ? {} : { claimId }) },
      now,
    ),
  );
}

test('offer is non-consuming, body-free and repeatable', () => {
  const fixture = storageFixture();
  const memoryId = seedHandoff(fixture);
  const read = () =>
    withStorageRead(fixture.runtime, fixture.projectRoot, (db, scope) =>
      offerHandoffs(db, scope.namespace, new Date().toISOString()),
    );
  const first = read();
  const second = read();
  assert.deepEqual(first, second);
  assert.equal(first.offers.length, 1);
  const offer = first.offers[0];
  assert.equal(offer?.memoryId, memoryId);
  assert.equal(offer?.sessionBase, sessionBase);
  assert.equal(offer?.handoffGeneration, 1);
  assert.equal(offer?.offerable, true);
  assert.equal(offer?.claimState, null);
  assert.deepEqual(offer?.source.sourceRefs, ['test:claim-fixture']);
  const serialized = JSON.stringify(first);
  assert.ok(!serialized.includes('Only the owning session'));
  assert.ok(!serialized.includes('Claimable handoff'));
  assert.ok(!serialized.includes('summary'));
  withStorageRead(fixture.runtime, fixture.projectRoot, (db) => {
    assert.equal(countRows(db, 'handoff_claims'), 0);
  });
});

test('two racers: exactly one owner wins the atomic CAS, the loser never reads the body', () => {
  const fixture = storageFixture();
  seedHandoff(fixture);
  const winner = accept(fixture, ownerA);
  assert.equal(winner.action, 'accepted');
  assert.equal(winner.claim.state, 'accepted');
  assert.ok(winner.body.includes('Only the owning session'));

  let loserError: unknown;
  try {
    accept(fixture, ownerB);
  } catch (error) {
    loserError = error;
  }
  assert.ok(loserError instanceof HandoffClaimError);
  assert.equal((loserError as HandoffClaimError).code, 'claim-held');
  assert.ok(!(loserError as Error).message.includes('Only the owning session'));
  withStorageRead(fixture.runtime, fixture.projectRoot, (db) => {
    assert.equal(countRows(db, 'handoff_claims'), 1);
    const row = readHandoffClaimRow(db, sessionBase, 1);
    assert.equal(row?.owner_session, ownerA);
    assert.equal(row?.state, 'accepted');
  });
});

test('response lost: the same owner re-fetches idempotently with the stable claimId', () => {
  const fixture = storageFixture();
  seedHandoff(fixture);
  const claimId = newClaimId();
  const first = accept(fixture, ownerA, claimId);
  assert.equal(first.action, 'accepted');
  assert.equal(first.claim.claimId, claimId);

  const retry = accept(fixture, ownerA, claimId);
  assert.equal(retry.action, 'unchanged');
  assert.equal(retry.reasonCode, 'claim-refetched');
  assert.equal(retry.claim.claimId, claimId);
  assert.equal(retry.body, first.body);

  // The owner may also re-fetch without remembering the generated claimId.
  const blindRetry = accept(fixture, ownerA);
  assert.equal(blindRetry.action, 'unchanged');
  assert.equal(blindRetry.claim.claimId, claimId);

  // A different claimId is a new mutation identity, not a re-fetch.
  assert.throws(() => accept(fixture, ownerA, newClaimId()), /claim-id-conflict/);
  // Another owner still cannot read the body after the lost response.
  assert.throws(() => accept(fixture, ownerB, claimId), /claim-held/);
});

test('ack requires the owning session and an accepted claim; it is idempotent', () => {
  const fixture = storageFixture();
  seedHandoff(fixture);
  const ackInput = (owner: string) => ({ session: sessionBase, generation: 1, owner });
  const ack = (owner: string) =>
    withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, now }) =>
      ackHandoff(db, ackInput(owner), now),
    );
  assert.throws(() => ack(ownerA), /claim-not-found/);
  accept(fixture, ownerA);
  assert.throws(() => ack(ownerB), /claim-owner-mismatch/);
  const acknowledged = ack(ownerA);
  assert.equal(acknowledged.action, 'acknowledged');
  assert.equal(acknowledged.claim.state, 'acknowledged');
  assert.ok(acknowledged.claim.acknowledgedAt);
  const again = ack(ownerA);
  assert.equal(again.action, 'unchanged');
  // After ack the claim still blocks other owners until manual release.
  assert.throws(() => accept(fixture, ownerB), /claim-held/);
});

test('manual recovery: a crashed owner is replaced only through explicit release/reset', () => {
  const fixture = storageFixture();
  seedHandoff(fixture);
  accept(fixture, ownerA);
  const release = (input: { owner?: string; reset?: boolean }) =>
    withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, now }) =>
      releaseHandoff(db, { session: sessionBase, generation: 1, ...input }, now),
    );
  // Owner B cannot take over automatically.
  assert.throws(() => accept(fixture, ownerB), /claim-held/);
  assert.throws(() => release({ owner: ownerB }), /claim-owner-mismatch/);
  assert.throws(() => release({}), /release-confirmation-required/);
  // The matching owner may release normally.
  const ownerRelease = release({ owner: ownerA });
  assert.equal(ownerRelease.action, 'released');
  assert.equal(ownerRelease.reasonCode, 'claim-released');
  const takeover = accept(fixture, ownerB);
  assert.equal(takeover.action, 'accepted');
  assert.equal(takeover.claim.ownerSession, ownerB);
  assert.notEqual(takeover.claim.claimId, ownerRelease.claim.claimId);

  // A lost owner session requires the explicit manual reset path.
  assert.throws(() => release({ owner: ownerA }), /claim-owner-mismatch/);
  const reset = release({ reset: true });
  assert.equal(reset.action, 'released');
  assert.equal(reset.reasonCode, 'claim-reset');
  const reaccept = accept(fixture, ownerA);
  assert.equal(reaccept.action, 'accepted');
  // Release is idempotent once released.
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db, now }) => {
    releaseHandoff(db, { session: sessionBase, generation: 1, reset: true }, now);
  });
  const releasedAgain = release({ reset: true });
  assert.equal(releasedAgain.action, 'unchanged');
});

test('accept never modifies the handoff document or Task state, and rebuilds Core in the same transaction', () => {
  const fixture = storageFixture();
  const memoryId = seedHandoff(fixture);
  const before = withStorageRead(fixture.runtime, fixture.projectRoot, (db) => ({
    core: db.prepare('SELECT rebuilt_at FROM core_entries LIMIT 1').get() as
      | { rebuilt_at: string }
      | undefined,
    document: db
      .prepare('SELECT status, revision FROM memory_documents WHERE memory_id = ? LIMIT 1')
      .get(memoryId) as { status: string; revision: number },
  }));
  const accepted = accept(fixture, ownerA);
  const after = withStorageRead(fixture.runtime, fixture.projectRoot, (db) => ({
    core: db.prepare('SELECT rebuilt_at FROM core_entries LIMIT 1').get() as
      | { rebuilt_at: string }
      | undefined,
    document: db
      .prepare('SELECT status, revision FROM memory_documents WHERE memory_id = ? LIMIT 1')
      .get(memoryId) as { status: string; revision: number },
  }));
  assert.equal(after.document.status, 'active');
  assert.equal(after.document.revision, before.document.revision);
  assert.equal(after.core?.rebuilt_at, accepted.claim.acceptedAt);
  assert.notEqual(after.core?.rebuilt_at, before.core?.rebuilt_at);
});

test('a failed accept rolls back the claim and the Core rebuild together', () => {
  const fixture = storageFixture();
  const memoryId = seedHandoff(fixture);
  // Remove the narrative body: the CAS succeeds but the body release fails,
  // proving claim + Core share one owning transaction with rollback.
  rmSync(join(fixture.memoryRoot, documentBodyPath(fixture.namespace, memoryId)));
  const coreBefore = withStorageRead(fixture.runtime, fixture.projectRoot, (db) =>
    db.prepare('SELECT rebuilt_at FROM core_entries LIMIT 1').get(),
  );
  assert.throws(() => accept(fixture, ownerA));
  withStorageRead(fixture.runtime, fixture.projectRoot, (db) => {
    assert.equal(countRows(db, 'handoff_claims'), 0);
    assert.deepEqual(db.prepare('SELECT rebuilt_at FROM core_entries LIMIT 1').get(), coreBefore);
  });
});

test('accept is scope-bound: another project handoff is not claimable here', () => {
  const fixture = storageFixture();
  const otherProject = join(fixture.root, 'other-checkout');
  mkdirSync(otherProject, { recursive: true });
  initializeProjectStorage(fixture.runtime, otherProject);
  const otherScope = resolveStorageScope(fixture.runtime, otherProject);
  const memoryId = newMemoryId();
  withStorageTransaction(fixture.runtime, otherProject, ({ root, db, now }) => {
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
          title: 'Other project handoff',
          summary: '',
          namespace: otherScope.namespace,
          disclosure: 'project',
          relevance: { paths: [], workstreams: [sessionBase], sessions: [sessionBase] },
          retention: 'workstream',
          sourceRefs: [],
          createdAt: now,
          updatedAt: now,
          bodyPath: documentBodyPath(otherScope.namespace, memoryId),
          semanticDigest: bodySemanticDigest('episode', bodyText),
        },
        body: bodyText,
        writer: 'project',
      },
      { now },
    );
  });
  assert.throws(() => accept(fixture, ownerA), /handoff-not-found/);
  const otherAccept = withStorageTransaction(
    fixture.runtime,
    otherProject,
    ({ root, db, scope, now }) =>
      acceptHandoff(
        root,
        db,
        scope.namespace,
        { session: sessionBase, generation: 1, owner: ownerA },
        now,
      ),
  );
  assert.equal(otherAccept.action, 'accepted');
});
