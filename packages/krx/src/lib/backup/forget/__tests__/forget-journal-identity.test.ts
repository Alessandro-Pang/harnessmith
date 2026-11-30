import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { seedStorageFinding, syncFixture } from '../../../../__tests__/helpers/backup-sync.js';
import { centralProjectMemoryRoot } from '../../../memory/project/central-store.js';
import { backupRegistryRoot } from '../../../memory/project/project-registry-files.js';
import { canonicalJsonFile } from '../../../memory/storage/canonical-json.js';
import { openStorageDb } from '../../../memory/storage/storage-db.js';
import { readDeletionControl } from '../../sync/sync-controls.js';
import { armSyncTestFault, clearSyncTestFaults } from '../../sync/sync-test-faults.js';
import { applyForget } from '../forget-apply.js';
import { planForget } from '../forget-plan.js';

/**
 * WP7 review items 12/3/4: the forget journal must be a strictly validated,
 * bounded, non-symlink schema 2 record that persists the normalized
 * scope/request/targets. Committed replay matches the exact authorized
 * targets; a real pending crash journal carries full targets plus progress
 * and replay finishes the remaining cleanup before committing.
 */
function journalPathFor(stateRoot: string, proposalId: string): string {
  return join(
    backupRegistryRoot(stateRoot),
    'forget',
    `${proposalId.slice('sha256:'.length)}.json`,
  );
}

function countRows(memoryRoot: string, table: string): number {
  const db = openStorageDb(memoryRoot, { readOnly: true });
  try {
    return (db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as { total: number }).total;
  } finally {
    db.close();
  }
}

describe('forget journal identity and crash replay', () => {
  test('proposalId must be a full sha256 digest before any journal access', () => {
    const { runtime, sourceRoot } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    planForget(runtime, sourceRoot, { memoryIds: [seeded.memoryId] });
    for (const proposalId of ['sha256:zzzz', 'not-a-digest', `sha256:${'g'.repeat(64)}`]) {
      expect(() =>
        applyForget({
          runtime,
          projectRoot: sourceRoot,
          request: { memoryIds: [seeded.memoryId] },
          proposalId,
        }),
      ).toThrow(/Invalid forget proposal ID/);
    }
    // The target is untouched by the rejected replays.
    const memoryRoot = centralProjectMemoryRoot(runtime, seeded.namespace.slice('project:'.length));
    expect(countRows(memoryRoot, 'memory_documents')).toBe(1);
  });

  test('an unsupported journal schema fails closed instead of replaying', () => {
    const { runtime, sourceRoot } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const plan = planForget(runtime, sourceRoot, { memoryIds: [seeded.memoryId] });
    applyForget({
      runtime,
      projectRoot: sourceRoot,
      request: { memoryIds: [seeded.memoryId] },
      proposalId: plan.proposalId,
    });
    const path = journalPathFor(runtime.stateRoot, plan.proposalId);
    const journal = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    writeFileSync(path, canonicalJsonFile({ ...journal, schemaVersion: 1 }));
    expect(() =>
      applyForget({
        runtime,
        projectRoot: sourceRoot,
        request: { memoryIds: [seeded.memoryId] },
        proposalId: plan.proposalId,
      }),
    ).toThrow(/unsupported/i);
  });

  test('a symlinked journal is rejected by the bounded nonlinked reader', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const plan = planForget(runtime, sourceRoot, { memoryIds: [seeded.memoryId] });
    applyForget({
      runtime,
      projectRoot: sourceRoot,
      request: { memoryIds: [seeded.memoryId] },
      proposalId: plan.proposalId,
    });
    const path = journalPathFor(runtime.stateRoot, plan.proposalId);
    const copy = join(root, 'journal-copy.json');
    rmSync(path);
    // Point the journal at an external regular file through a symlink.
    writeFileSync(copy, canonicalJsonFile({ schemaVersion: 2, status: 'committed' }));
    symlinkSync(copy, path);
    expect(() =>
      applyForget({
        runtime,
        projectRoot: sourceRoot,
        request: { memoryIds: [seeded.memoryId] },
        proposalId: plan.proposalId,
      }),
    ).toThrow(/regular non-symlink|invalid/i);
  });

  test('committed replay refuses a different request/target set (forget A, reuse for B)', () => {
    const { runtime, sourceRoot } = syncFixture();
    const recordA = seedStorageFinding(runtime, sourceRoot, { title: 'Record A' });
    const recordB = seedStorageFinding(runtime, sourceRoot, { title: 'Record B' });
    const planA = planForget(runtime, sourceRoot, { memoryIds: [recordA.memoryId] });
    const applied = applyForget({
      runtime,
      projectRoot: sourceRoot,
      request: { memoryIds: [recordA.memoryId] },
      proposalId: planA.proposalId,
    });
    expect(applied.status).toBe('complete');
    // Reusing A's committed proposal while asking to forget B must never
    // report success for B.
    expect(() =>
      applyForget({
        runtime,
        projectRoot: sourceRoot,
        request: { memoryIds: [recordB.memoryId] },
        proposalId: planA.proposalId,
      }),
    ).toThrow(/identity|does not match/i);
    const memoryRoot = centralProjectMemoryRoot(
      runtime,
      recordA.namespace.slice('project:'.length),
    );
    const db = openStorageDb(memoryRoot, { readOnly: true });
    try {
      expect(
        db
          .prepare('SELECT COUNT(*) AS total FROM memory_documents WHERE memory_id = ?')
          .get(recordB.memoryId) as { total: number },
      ).toEqual({ total: 1 });
    } finally {
      db.close();
    }
  });

  test('a real pending crash journal carries targets and progress; replay finishes cleanup', () => {
    const { runtime, sourceRoot } = syncFixture();
    const recordA = seedStorageFinding(runtime, sourceRoot, { title: 'Crash A' });
    const recordB = seedStorageFinding(runtime, sourceRoot, { title: 'Crash B' });
    const request = { memoryIds: [recordB.memoryId, recordA.memoryId] };
    const plan = planForget(runtime, sourceRoot, request);
    expect(plan.conflicts).toEqual([]);

    // Crash after the first target is fully cleaned and its progress recorded.
    armSyncTestFault('forget-target-committed', { times: 1 });
    try {
      expect(() =>
        applyForget({ runtime, projectRoot: sourceRoot, request, proposalId: plan.proposalId }),
      ).toThrow(/Injected sync fault/);
    } finally {
      clearSyncTestFaults();
    }

    // Inspect the real pending bytes: full authorized targets plus progress.
    const path = journalPathFor(runtime.stateRoot, plan.proposalId);
    expect(existsSync(path)).toBe(true);
    const pending = JSON.parse(readFileSync(path, 'utf8')) as {
      status: string;
      forgottenKeys: string[];
      targets: Array<{ key: string; contentDigest: string | null }>;
      request: { memoryIds: string[] };
      scope: string;
    };
    expect(pending.status).toBe('pending');
    expect(pending.targets).toHaveLength(2);
    expect(pending.forgottenKeys).toHaveLength(1);
    expect(pending.request.memoryIds).toEqual([recordA.memoryId, recordB.memoryId].sort());
    expect(pending.scope).toBe('project');
    const keyA = `record:${recordA.namespace}:${recordA.memoryId}`;
    const keyB = `record:${recordB.namespace}:${recordB.memoryId}`;
    expect(pending.targets.map((target) => target.key).sort()).toEqual([keyA, keyB].sort());
    expect(pending.targets.every((target) => target.contentDigest !== null)).toBe(true);

    // Replay the same proposal: it must finish the remaining cleanup and commit.
    const replay = applyForget({
      runtime,
      projectRoot: sourceRoot,
      request,
      proposalId: plan.proposalId,
    });
    expect(replay.status).toBe('complete');
    expect(replay.forgottenKeys.sort()).toEqual([keyA, keyB].sort());
    const memoryRoot = centralProjectMemoryRoot(
      runtime,
      recordA.namespace.slice('project:'.length),
    );
    expect(countRows(memoryRoot, 'memory_documents')).toBe(0);
    const db = openStorageDb(memoryRoot, { readOnly: true });
    try {
      expect(readDeletionControl(db, recordA.namespace, recordA.memoryId)).toBeDefined();
      expect(readDeletionControl(db, recordB.namespace, recordB.memoryId)).toBeDefined();
    } finally {
      db.close();
    }
    const committed = JSON.parse(readFileSync(path, 'utf8')) as {
      status: string;
      forgottenKeys: string[];
    };
    expect(committed.status).toBe('committed');
    expect(committed.forgottenKeys.sort()).toEqual([keyA, keyB].sort());
  });
});
