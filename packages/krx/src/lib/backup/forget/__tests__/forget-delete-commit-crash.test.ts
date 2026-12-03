import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { seedStorageFinding, syncFixture } from '../../../../__tests__/helpers/backup-sync.js';
import type { harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import {
  globalStorageFixture,
  testDocument,
} from '../../../../__tests__/helpers/memory-storage.js';
import { reconcileProfileEntry } from '../../../memory/profile/profile-store.js';
import { centralProjectMemoryRoot } from '../../../memory/project/central-store.js';
import { backupRegistryRoot } from '../../../memory/project/project-registry-files.js';
import { documentBodyPath } from '../../../memory/storage/memory-identity.js';
import { openStorageDb } from '../../../memory/storage/storage-db.js';
import { readDocumentRow } from '../../../memory/storage/storage-rows.js';
import { withStorageTransaction } from '../../../memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../../memory/storage/write/write-validated.js';
import { mutateSyncBase, readSyncBase, withAppliedBase } from '../../sync/sync-base.js';
import type { SyncBaseEntry } from '../../sync/sync-contract.js';
import { readDeletionControl } from '../../sync/sync-controls.js';
import { armSyncTestFault, clearSyncTestFaults } from '../../sync/sync-test-faults.js';
import { applyForget } from '../forget-apply.js';
import { deleteRecord } from '../forget-apply-write.js';
import {
  journalTargetsFor,
  normalizeForgetRequest,
  writeForgetJournal,
} from '../forget-journal.js';
import { type ForgetPlan, planForget } from '../forget-plan.js';
import { buildTombstones } from '../forget-tombstones.js';

/**
 * Final-review Backup P1 #1: a crash after deleteRecord/forgetProfileEntry
 * commits but before the forgottenKeys progress write leaves a pending journal
 * that does not name the already-deleted target. Replan sees found=false /
 * target-not-found; replay must use the durable journal authorization plus a
 * matching tombstone to prove the deletion, adopt the key into cleanup/result,
 * and fail closed when the evidence is missing or drifted.
 */
const seedDigest = `sha256:${'a'.repeat(64)}`;

function baseEntry(
  key: string,
  kind: 'record' | 'profile',
  memoryId: string | null,
  profileKey: string | null,
  namespace: SyncBaseEntry['namespace'],
  contentDigest: string,
): SyncBaseEntry {
  return {
    key,
    kind,
    memoryId,
    profileKey,
    namespace,
    typedIdentity: null,
    contentDigest,
    parentContentDigest: null,
    resourcePath: `records/${key}`,
  };
}

function seedAppliedBase(
  runtime: ReturnType<typeof harnessRuntime>,
  scope: 'project' | 'global',
  projectId: string | null,
  entries: SyncBaseEntry[],
): void {
  mutateSyncBase(runtime.stateRoot, scope, projectId ?? undefined, (base) =>
    withAppliedBase(base, scope, null, projectId, {
      bundleId: 'backup_seed',
      sourceDigest: seedDigest,
      bundleDigest: seedDigest,
      appliedAt: new Date().toISOString(),
      entries: Object.fromEntries(entries.map((entry) => [entry.key, entry])),
    }),
  );
}

function appliedKeys(
  runtime: ReturnType<typeof harnessRuntime>,
  scope: 'project' | 'global',
  projectId: string | null,
): string[] {
  const base = readSyncBase(runtime.stateRoot, scope, projectId ?? undefined);
  return Object.keys(base?.applied?.entries ?? {}).sort();
}

function journalPathFor(stateRoot: string, proposalId: string): string {
  return join(
    backupRegistryRoot(stateRoot),
    'forget',
    `${proposalId.slice('sha256:'.length)}.json`,
  );
}

/**
 * Reproduce the exact crash window without relying on the fault seam: run the
 * real deleteRecord for the first authorized target, then persist a pending
 * journal whose forgottenKeys progress does not yet name it.
 */
function deleteFirstTargetBeforeProgress(
  runtime: ReturnType<typeof harnessRuntime>,
  projectRoot: string | undefined,
  request: { memoryIds?: string[]; profileKeys?: string[] },
  plan: ForgetPlan,
): void {
  withStorageTransaction(runtime, projectRoot ?? 'global', ({ root, db, now }) => {
    const { controls, controlDigest } = buildTombstones(db, plan, now);
    const target = plan.targets[0];
    if (!target) throw new Error('Expected an authorized forget target');
    const memoryId = target.memoryId as string;
    const namespace = target.namespace as NonNullable<SyncBaseEntry['namespace']>;
    const parentDigest = readDocumentRow(db, memoryId)?.parent_content_digest ?? null;
    deleteRecord(
      root,
      db,
      runtime,
      memoryId,
      namespace,
      target.contentDigest as string,
      parentDigest,
      controls.find((control) => control.memoryId === memoryId)?.typedIdentity ?? {
        type: 'finding',
        kind: 'distilled',
      },
      controlDigest,
      plan.proposalId,
      now,
    );
  });
  writeForgetJournal(runtime.stateRoot, {
    schemaVersion: 2,
    proposalId: plan.proposalId,
    status: 'pending',
    scope: plan.scope,
    projectId: plan.projectId,
    targetMemoryRoot: plan.targetMemoryRoot,
    request: normalizeForgetRequest(request),
    targets: journalTargetsFor(plan),
    forgottenKeys: [],
    updatedAt: new Date().toISOString(),
  });
}

function seedGlobalSharedRecord(runtime: ReturnType<typeof harnessRuntime>): {
  memoryId: string;
  contentDigest: string;
  namespace: 'global:shared';
} {
  const namespace = 'global:shared' as const;
  let outcome: { memoryId: string; contentDigest: string } | undefined;
  withStorageTransaction(runtime, 'global', ({ root, db, now }) => {
    const input = testDocument(namespace, {
      kind: 'distilled',
      retention: 'durable',
      disclosure: 'shared',
    });
    const result = writeValidatedDocument(root, db, { ...input, writer: 'global-shared' }, { now });
    if (result.status !== 'committed') throw new Error('global seed failed');
    outcome = { memoryId: result.memoryId, contentDigest: result.contentDigest };
  });
  return { ...(outcome as { memoryId: string; contentDigest: string }), namespace };
}

function seedProfile(runtime: ReturnType<typeof harnessRuntime>, key: string): string {
  let digest = '';
  withStorageTransaction(runtime, 'global', ({ db, now }) => {
    const result = reconcileProfileEntry(
      db,
      {
        key,
        value: 'Always answer in Chinese',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 'test:forget-delete-commit-crash',
      },
      now,
    );
    if (result.action === 'blocked' || result.action === 'conflict') {
      throw new Error('profile seed failed');
    }
    digest = result.entry.content_digest;
  });
  return digest;
}

describe('forget crash between delete commit and progress write', () => {
  test('replay adopts a journal-authorized record deleted before progress was durable', () => {
    const { runtime, sourceRoot } = syncFixture();
    const first = seedStorageFinding(runtime, sourceRoot, { title: 'Crash first' });
    const second = seedStorageFinding(runtime, sourceRoot, { title: 'Crash second' });
    const keyFirst = `record:${first.namespace}:${first.memoryId}`;
    const keySecond = `record:${second.namespace}:${second.memoryId}`;
    const projectId = first.namespace.slice('project:'.length);
    seedAppliedBase(runtime, 'project', projectId, [
      baseEntry(keyFirst, 'record', first.memoryId, null, first.namespace, first.contentDigest),
      baseEntry(keySecond, 'record', second.memoryId, null, second.namespace, second.contentDigest),
    ]);

    const request = { memoryIds: [first.memoryId, second.memoryId] };
    const plan = planForget(runtime, sourceRoot, request);
    expect(plan.conflicts).toEqual([]);
    deleteFirstTargetBeforeProgress(runtime, sourceRoot, request, plan);

    const replay = applyForget({
      runtime,
      projectRoot: sourceRoot,
      request,
      proposalId: plan.proposalId,
    });
    expect(replay.status).toBe('complete');
    expect([...replay.forgottenKeys].sort()).toEqual([keyFirst, keySecond].sort());
    expect(appliedKeys(runtime, 'project', projectId)).toEqual([]);

    const memoryRoot = centralProjectMemoryRoot(runtime, projectId);
    expect(existsSync(join(memoryRoot, documentBodyPath(first.namespace, first.memoryId)))).toBe(
      false,
    );
    const db = openStorageDb(memoryRoot, { readOnly: true });
    try {
      expect(
        (
          db
            .prepare('SELECT COUNT(*) AS total FROM core_entries WHERE memory_id = ?')
            .get(first.memoryId) as { total: number }
        ).total,
      ).toBe(0);
      expect(readDeletionControl(db, first.namespace, first.memoryId)?.proposal_id).toBe(
        plan.proposalId,
      );
    } finally {
      db.close();
    }
  });

  test('a real fault after delete commit leaves pending progress; replay finishes both records', () => {
    const { runtime, sourceRoot } = syncFixture();
    const first = seedStorageFinding(runtime, sourceRoot, { title: 'Fault first' });
    const second = seedStorageFinding(runtime, sourceRoot, { title: 'Fault second' });
    const keyFirst = `record:${first.namespace}:${first.memoryId}`;
    const keySecond = `record:${second.namespace}:${second.memoryId}`;
    const projectId = first.namespace.slice('project:'.length);
    seedAppliedBase(runtime, 'project', projectId, [
      baseEntry(keyFirst, 'record', first.memoryId, null, first.namespace, first.contentDigest),
      baseEntry(keySecond, 'record', second.memoryId, null, second.namespace, second.contentDigest),
    ]);
    const request = { memoryIds: [first.memoryId, second.memoryId] };
    const plan = planForget(runtime, sourceRoot, request);

    armSyncTestFault('forget-target-deleted', { times: 1 });
    try {
      expect(() =>
        applyForget({ runtime, projectRoot: sourceRoot, request, proposalId: plan.proposalId }),
      ).toThrow(/Injected sync fault/);
    } finally {
      clearSyncTestFaults();
    }
    const pending = JSON.parse(
      readFileSync(journalPathFor(runtime.stateRoot, plan.proposalId), 'utf8'),
    ) as {
      status: string;
      forgottenKeys: string[];
    };
    expect(pending.status).toBe('pending');
    expect(pending.forgottenKeys).toEqual([]);

    const replay = applyForget({
      runtime,
      projectRoot: sourceRoot,
      request,
      proposalId: plan.proposalId,
    });
    expect(replay.status).toBe('complete');
    expect([...replay.forgottenKeys].sort()).toEqual([keyFirst, keySecond].sort());
    expect(appliedKeys(runtime, 'project', projectId)).toEqual([]);
  });

  test('replay adopts a profile deleted before progress was durable (global)', () => {
    const { runtime } = globalStorageFixture();
    const key = 'communication.language';
    const digest = seedProfile(runtime, key);
    const identity = `profile:${key}`;
    seedAppliedBase(runtime, 'global', null, [
      baseEntry(identity, 'profile', null, key, null, digest),
    ]);
    const request = { profileKeys: [key] };
    const plan = planForget(runtime, undefined, request);
    expect(plan.conflicts).toEqual([]);

    armSyncTestFault('forget-target-deleted', { times: 1 });
    try {
      expect(() => applyForget({ runtime, request, proposalId: plan.proposalId })).toThrow(
        /Injected sync fault/,
      );
    } finally {
      clearSyncTestFaults();
    }
    const pending = JSON.parse(
      readFileSync(journalPathFor(runtime.stateRoot, plan.proposalId), 'utf8'),
    ) as {
      status: string;
      forgottenKeys: string[];
    };
    expect(pending.status).toBe('pending');
    expect(pending.forgottenKeys).toEqual([]);

    const replay = applyForget({ runtime, request, proposalId: plan.proposalId });
    expect(replay.status).toBe('complete');
    expect(replay.forgottenKeys).toEqual([identity]);
    expect(appliedKeys(runtime, 'global', null)).toEqual([]);
    const db = openStorageDb(runtime.memoryHome, { readOnly: true });
    try {
      expect(readDeletionControl(db, 'global', key)?.content_digest).toBe(digest);
      expect(
        (db.prepare('SELECT COUNT(*) AS total FROM profile_entries').get() as { total: number })
          .total,
      ).toBe(0);
    } finally {
      db.close();
    }
  });

  test('replay adopts a global record with its canonical namespace key', () => {
    const { runtime } = globalStorageFixture();
    const seeded = seedGlobalSharedRecord(runtime);
    const canonicalKey = `record:${seeded.namespace}:${seeded.memoryId}`;
    seedAppliedBase(runtime, 'global', null, [
      baseEntry(
        canonicalKey,
        'record',
        seeded.memoryId,
        null,
        seeded.namespace,
        seeded.contentDigest,
      ),
    ]);
    const request = { memoryIds: [seeded.memoryId] };
    const plan = planForget(runtime, undefined, request);
    expect(plan.conflicts).toEqual([]);
    deleteFirstTargetBeforeProgress(runtime, undefined, request, plan);

    const replay = applyForget({ runtime, request, proposalId: plan.proposalId });
    expect(replay.status).toBe('complete');
    expect(replay.forgottenKeys).toEqual([canonicalKey]);
    expect(appliedKeys(runtime, 'global', null)).toEqual([]);
    expect(
      existsSync(join(runtime.memoryHome, documentBodyPath(seeded.namespace, seeded.memoryId))),
    ).toBe(false);
  });

  test('replay fails closed when the authorized tombstone is missing', () => {
    const { runtime, sourceRoot } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const projectId = seeded.namespace.slice('project:'.length);
    const key = `record:${seeded.namespace}:${seeded.memoryId}`;
    seedAppliedBase(runtime, 'project', projectId, [
      baseEntry(key, 'record', seeded.memoryId, null, seeded.namespace, seeded.contentDigest),
    ]);
    const request = { memoryIds: [seeded.memoryId] };
    const plan = planForget(runtime, sourceRoot, request);
    deleteFirstTargetBeforeProgress(runtime, sourceRoot, request, plan);
    withStorageTransaction(runtime, sourceRoot, ({ db }) => {
      db.prepare('DELETE FROM deletion_controls WHERE namespace = ? AND memory_id = ?').run(
        seeded.namespace,
        seeded.memoryId,
      );
    });
    expect(() =>
      applyForget({ runtime, projectRoot: sourceRoot, request, proposalId: plan.proposalId }),
    ).toThrow(/recovery-required|cannot prove|deletion/i);
    // Fail-closed: the unauthorized cleanup never strips the sync base entry.
    expect(appliedKeys(runtime, 'project', projectId)).toEqual([key]);
  });

  test('replay fails closed when the tombstone deletion version drifted', () => {
    const { runtime, sourceRoot } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const request = { memoryIds: [seeded.memoryId] };
    const plan = planForget(runtime, sourceRoot, request);
    deleteFirstTargetBeforeProgress(runtime, sourceRoot, request, plan);
    withStorageTransaction(runtime, sourceRoot, ({ db }) => {
      db.prepare(
        'UPDATE deletion_controls SET content_digest = ? WHERE namespace = ? AND memory_id = ?',
      ).run(`sha256:${'b'.repeat(64)}`, seeded.namespace, seeded.memoryId);
    });
    expect(() =>
      applyForget({ runtime, projectRoot: sourceRoot, request, proposalId: plan.proposalId }),
    ).toThrow(/recovery-required|cannot prove|drift/i);
  });

  test('profile replay fails closed when the tombstone control_id drifted', () => {
    const { runtime } = globalStorageFixture();
    const key = 'communication.language';
    const digest = seedProfile(runtime, key);
    const identity = `profile:${key}`;
    seedAppliedBase(runtime, 'global', null, [
      baseEntry(identity, 'profile', null, key, null, digest),
    ]);
    const request = { profileKeys: [key] };
    const plan = planForget(runtime, undefined, request);
    expect(plan.conflicts).toEqual([]);

    armSyncTestFault('forget-target-deleted', { times: 1 });
    try {
      expect(() => applyForget({ runtime, request, proposalId: plan.proposalId })).toThrow(
        /Injected sync fault/,
      );
    } finally {
      clearSyncTestFaults();
    }
    // Drift only control_id; content_digest/proposal_id/typed_identity still match,
    // so the profile branch must verify control_id explicitly to fail closed.
    withStorageTransaction(runtime, 'global', ({ db }) => {
      db.prepare(
        'UPDATE deletion_controls SET control_id = ? WHERE namespace = ? AND memory_id = ?',
      ).run('ctl_drifted0000000000000000000000', 'global', key);
    });
    expect(() => applyForget({ runtime, request, proposalId: plan.proposalId })).toThrow(
      /recovery-required|cannot prove|mismatch/i,
    );
    // Fail-closed: the unauthorized cleanup never strips the sync base entry.
    expect(appliedKeys(runtime, 'global', null)).toEqual([identity]);
  });
});
