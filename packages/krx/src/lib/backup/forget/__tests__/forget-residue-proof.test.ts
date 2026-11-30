import { existsSync, linkSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { seedStorageFinding, syncFixture } from '../../../../__tests__/helpers/backup-sync.js';
import type { harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { globalStorageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { reconcileProfileEntry } from '../../../memory/profile/profile-store.js';
import { centralProjectMemoryRoot } from '../../../memory/project/central-store.js';
import { renderBodyDocument } from '../../../memory/storage/memory-digest.js';
import { documentBodyPath } from '../../../memory/storage/memory-identity.js';
import { openStorageDb } from '../../../memory/storage/storage-db.js';
import { readDocumentRow } from '../../../memory/storage/storage-rows.js';
import { withStorageTransaction } from '../../../memory/storage/storage-transaction.js';
import { mutateSyncBase, readSyncBase, withAppliedBase } from '../../sync/sync-base.js';
import type { SyncBaseEntry } from '../../sync/sync-contract.js';
import { readDeletionControl } from '../../sync/sync-controls.js';
import { armSyncTestFault, clearSyncTestFaults } from '../../sync/sync-test-faults.js';
import { applyForget } from '../forget-apply.js';
import { deleteRecord, scrubRecord } from '../forget-apply-write.js';
import {
  journalTargetsFor,
  normalizeForgetRequest,
  writeForgetJournal,
} from '../forget-journal.js';
import { type ForgetPlan, planForget } from '../forget-plan.js';
import { buildTombstones } from '../forget-tombstones.js';

/**
 * Final-review Backup P1: cleanProvenDeletedResidue must prove the exact deleted
 * (scrubbed) body bytes bound to the journal/tombstone-authorized identity before
 * removing a surviving canonical body. A crash between the delete DB-commit and
 * the body rename leaves the deterministic scrubbed preimage; any new, tampered,
 * linked or drifted body at that path must fail closed with recovery-required and
 * stay in place — never deleted on path existence alone.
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

interface CrashScene {
  memoryId: string;
  namespace: NonNullable<SyncBaseEntry['namespace']>;
  projectId: string;
  key: string;
  bodyAbs: string;
  memoryRoot: string;
  request: { memoryIds: string[] };
  plan: ForgetPlan;
}

/**
 * Reproduce the delete-commit crash for one project record: scrub + delete the
 * row/tombstone (the real forgetTarget order), then persist a pending journal
 * whose forgottenKeys progress does not yet name it. The canonical body is left
 * absent by deleteRecord; each test plants the exact residue a crash could leave.
 */
function crashDeleteRecord(
  runtime: ReturnType<typeof harnessRuntime>,
  sourceRoot: string,
): CrashScene {
  const seeded = seedStorageFinding(runtime, sourceRoot, { title: 'Residue proof' });
  const projectId = seeded.namespace.slice('project:'.length);
  const key = `record:${seeded.namespace}:${seeded.memoryId}`;
  seedAppliedBase(runtime, 'project', projectId, [
    baseEntry(key, 'record', seeded.memoryId, null, seeded.namespace, seeded.contentDigest),
  ]);
  const request = { memoryIds: [seeded.memoryId] };
  const plan = planForget(runtime, sourceRoot, request);
  expect(plan.conflicts).toEqual([]);
  withStorageTransaction(runtime, sourceRoot, ({ root, db, now }) => {
    const { controls, controlDigest } = buildTombstones(db, plan, now);
    const target = plan.targets[0];
    if (!target) throw new Error('Expected an authorized forget target');
    const memoryId = target.memoryId as string;
    const namespace = target.namespace as NonNullable<SyncBaseEntry['namespace']>;
    scrubRecord(root, db, memoryId, now);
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
  const memoryRoot = centralProjectMemoryRoot(runtime, projectId);
  return {
    memoryId: seeded.memoryId,
    namespace: seeded.namespace,
    projectId,
    key,
    bodyAbs: join(memoryRoot, documentBodyPath(seeded.namespace, seeded.memoryId)),
    memoryRoot,
    request,
    plan,
  };
}

/** Plant a regular mode-0600 body file at the canonical path (the residue). */
function plantBody(scene: CrashScene, content: string): void {
  writeFileSync(scene.bodyAbs, content, { mode: 0o600 });
}

function replay(scene: CrashScene, runtime: ReturnType<typeof harnessRuntime>, sourceRoot: string) {
  return applyForget({
    runtime,
    projectRoot: sourceRoot,
    request: scene.request,
    proposalId: scene.plan.proposalId,
  });
}

describe('forget proven-deleted residue body proof', () => {
  test('removes the legitimate scrubbed residue and completes replay', () => {
    const { runtime, sourceRoot } = syncFixture();
    const scene = crashDeleteRecord(runtime, sourceRoot);
    // The exact deterministic scrubbed preimage a crash before the body rename leaves.
    plantBody(scene, renderBodyDocument(scene.memoryId, ''));
    expect(existsSync(scene.bodyAbs)).toBe(true);

    const result = replay(scene, runtime, sourceRoot);
    expect(result.status).toBe('complete');
    expect(result.forgottenKeys).toEqual([scene.key]);
    expect(existsSync(scene.bodyAbs)).toBe(false);
    expect(appliedKeys(runtime, 'project', scene.projectId)).toEqual([]);
  });

  test('fails closed and preserves a non-empty new body at the canonical path', () => {
    const { runtime, sourceRoot } = syncFixture();
    const scene = crashDeleteRecord(runtime, sourceRoot);
    const drifted = renderBodyDocument(scene.memoryId, '# 结论\n\nBrand new secret content.\n');
    plantBody(scene, drifted);

    expect(() => replay(scene, runtime, sourceRoot)).toThrow(/recovery-required/i);
    // Scene preserved: the new body is NOT deleted and the sync base entry stays.
    expect(existsSync(scene.bodyAbs)).toBe(true);
    expect(readFileSync(scene.bodyAbs, 'utf8')).toBe(drifted);
    expect(appliedKeys(runtime, 'project', scene.projectId)).toEqual([scene.key]);
  });

  test('fails closed and preserves a tampered scrubbed body (appended byte)', () => {
    const { runtime, sourceRoot } = syncFixture();
    const scene = crashDeleteRecord(runtime, sourceRoot);
    const tampered = `${renderBodyDocument(scene.memoryId, '')}tampered`;
    plantBody(scene, tampered);

    expect(() => replay(scene, runtime, sourceRoot)).toThrow(/recovery-required/i);
    expect(existsSync(scene.bodyAbs)).toBe(true);
    expect(readFileSync(scene.bodyAbs, 'utf8')).toBe(tampered);
    expect(appliedKeys(runtime, 'project', scene.projectId)).toEqual([scene.key]);
  });

  test('fails closed and preserves a body whose frontmatter identity drifted', () => {
    const { runtime, sourceRoot } = syncFixture();
    const scene = crashDeleteRecord(runtime, sourceRoot);
    // Same canonical path, but the body claims a different memoryId.
    const otherId = `mem_${'b'.repeat(32)}`;
    const drifted = renderBodyDocument(otherId, '');
    plantBody(scene, drifted);

    expect(() => replay(scene, runtime, sourceRoot)).toThrow(/recovery-required/i);
    expect(existsSync(scene.bodyAbs)).toBe(true);
    expect(readFileSync(scene.bodyAbs, 'utf8')).toBe(drifted);
    expect(appliedKeys(runtime, 'project', scene.projectId)).toEqual([scene.key]);
  });

  test('fails closed and preserves a symlinked body', () => {
    const { runtime, sourceRoot } = syncFixture();
    const scene = crashDeleteRecord(runtime, sourceRoot);
    const target = join(scene.memoryRoot, 'staging', 'elsewhere.md');
    writeFileSync(target, renderBodyDocument(scene.memoryId, ''), { mode: 0o600 });
    symlinkSync(target, scene.bodyAbs);

    expect(() => replay(scene, runtime, sourceRoot)).toThrow(/recovery-required/i);
    expect(existsSync(scene.bodyAbs)).toBe(true);
    expect(existsSync(target)).toBe(true);
    expect(appliedKeys(runtime, 'project', scene.projectId)).toEqual([scene.key]);
  });

  test('fails closed and preserves a hardlinked body', () => {
    const { runtime, sourceRoot } = syncFixture();
    const scene = crashDeleteRecord(runtime, sourceRoot);
    plantBody(scene, renderBodyDocument(scene.memoryId, ''));
    const extraLink = join(scene.memoryRoot, 'staging', 'hardlink.md');
    linkSync(scene.bodyAbs, extraLink);

    expect(() => replay(scene, runtime, sourceRoot)).toThrow(/recovery-required/i);
    expect(existsSync(scene.bodyAbs)).toBe(true);
    expect(existsSync(extraLink)).toBe(true);
    expect(appliedKeys(runtime, 'project', scene.projectId)).toEqual([scene.key]);
  });

  test('profile replay completes with no body file (global, non-regression)', () => {
    const { runtime } = globalStorageFixture();
    const key = 'communication.language';
    let digest = '';
    withStorageTransaction(runtime, 'global', ({ db, now }) => {
      const result = reconcileProfileEntry(
        db,
        {
          key,
          value: 'Always answer in Chinese',
          evidence: 'explicit',
          confidence: 'high',
          sourceRef: 'test:forget-residue-proof',
        },
        now,
      );
      if (result.action === 'blocked' || result.action === 'conflict') {
        throw new Error('profile seed failed');
      }
      digest = result.entry.content_digest;
    });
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
    const result = applyForget({ runtime, request, proposalId: plan.proposalId });
    expect(result.status).toBe('complete');
    expect(result.forgottenKeys).toEqual([identity]);
    expect(appliedKeys(runtime, 'global', null)).toEqual([]);
    // Profiles are DB-only: replay completes without any record body-residue proof.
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
});
