import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { inspectProjectBackup } from '../lib/backup/bundle/backup-contract.js';
import { exportGlobalBackup } from '../lib/backup/bundle/backup-export.js';
import { applyGlobalBackupSync, planGlobalBackupSync } from '../lib/backup/sync/index.js';
import { readSyncBase } from '../lib/backup/sync/sync-base.js';
import { reconcileProfileEntry } from '../lib/memory/profile/profile-store.js';
import { writeGlobalShared } from '../lib/memory/shared/global-shared-writer.js';
import { openStorageDb } from '../lib/memory/storage/storage-db.js';
import { withStorageTransaction } from '../lib/memory/storage/storage-transaction.js';
import { harnessRuntime } from './helpers/harness.js';
import { globalStorageFixture } from './helpers/memory-storage.js';

function seedShared(runtime: ReturnType<typeof harnessRuntime>, conclusion: string) {
  return writeGlobalShared(
    runtime,
    {
      kind: 'finding',
      title: 'Shared lesson',
      conclusion,
      rationale: 'Because devices diverge.',
      application: 'Compare content digests.',
      evidence: ['Global sync suite covers this.'],
      sourceRefs: ['docs/design/final.md'],
      sourceProject: 'prj_source',
    },
    { log() {}, error() {} },
  );
}

function seedProfile(runtime: ReturnType<typeof harnessRuntime>, value: string) {
  return withStorageTransaction(runtime, 'global', ({ db, now }) =>
    reconcileProfileEntry(
      db,
      {
        key: 'communication.language',
        value,
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 'test:global',
      },
      now,
    ),
  );
}

describe('independent global bundle (T07-10)', () => {
  test('default global export carries shared findings but never the profile', () => {
    const { runtime, root } = globalStorageFixture();
    seedShared(runtime, 'Only content digests decide versions.');
    seedProfile(runtime, 'Always answer in Chinese');
    const manifest = exportGlobalBackup({ runtime, output: join(root, 'global-default') });
    expect(manifest.scope).toBe('global');
    expect(manifest.global?.includeProfile).toBe(false);
    expect(manifest.resources.some((resource) => resource.role === 'profile')).toBe(false);
    expect(
      manifest.resources.some((resource) => resource.path.startsWith('records/global-shared/')),
    ).toBe(true);
    inspectProjectBackup(join(root, 'global-default'));
  });

  test('explicit --include-profile exports per-key profile records', () => {
    const { runtime, root } = globalStorageFixture();
    seedProfile(runtime, 'Always answer in Chinese');
    const manifest = exportGlobalBackup({
      runtime,
      output: join(root, 'global-profile'),
      includeProfile: true,
    });
    expect(manifest.global?.includeProfile).toBe(true);
    const profileResource = manifest.resources.find((resource) => resource.role === 'profile');
    expect(profileResource?.path).toBe('profiles/communication.language.json');
    const inspected = inspectProjectBackup(join(root, 'global-profile'));
    const profile = JSON.parse(
      inspected.resources.find((resource) => resource.role === 'profile')?.content ?? '{}',
    );
    expect(profile.key).toBe('communication.language');
    expect(profile.revision).toBeUndefined();
    expect(profile.contentDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  test('global sync round-trips shared findings and profiles to a fresh device', () => {
    const { runtime, root } = globalStorageFixture();
    const shared = seedShared(runtime, 'Devices compare canonical records.');
    seedProfile(runtime, 'Always answer in Chinese');
    const bundleRoot = join(root, 'bundle');
    exportGlobalBackup({ runtime, output: bundleRoot, includeProfile: true });
    const deviceB = harnessRuntime(join(root, 'device-b'));
    const proposal = planGlobalBackupSync({ runtime: deviceB, bundleRoot });
    expect(proposal.scope).toBe('global');
    expect(proposal.conflicts).toEqual([]);
    const result = applyGlobalBackupSync({
      runtime: deviceB,
      bundleRoot,
      proposalId: proposal.proposalId,
    });
    expect(result.status).toBe('complete');
    expect(result.appliedKeys).toContain(`record:global:shared:${shared.memoryId}`);
    expect(result.appliedKeys).toContain('profile:communication.language');
    const base = readSyncBase(deviceB.stateRoot, 'global');
    expect(base?.applied?.entries[`record:global:shared:${shared.memoryId}`]?.contentDigest).toBe(
      shared.contentDigest,
    );
    const db = openStorageDb(deviceB.memoryHome, { readOnly: true });
    try {
      const row = db
        .prepare('SELECT content_digest FROM memory_documents WHERE memory_id = ? LIMIT 1')
        .get(shared.memoryId) as { content_digest: string };
      expect(row.content_digest).toBe(shared.contentDigest);
    } finally {
      db.close();
    }
  });

  test('profile conflicts compare contentDigest by key, never last-write-wins', () => {
    const { runtime, root } = globalStorageFixture();
    seedProfile(runtime, 'Always answer in Chinese');
    const bundleRoot = join(root, 'bundle');
    exportGlobalBackup({ runtime, output: bundleRoot, includeProfile: true });
    const deviceB = harnessRuntime(join(root, 'device-b'));
    const proposal = planGlobalBackupSync({ runtime: deviceB, bundleRoot });
    applyGlobalBackupSync({ runtime: deviceB, bundleRoot, proposalId: proposal.proposalId });
    // Both devices change the same key differently.
    seedProfile(runtime, 'Always answer in English');
    seedProfile(deviceB, 'Always answer in Japanese');
    const bundle2 = join(root, 'bundle2');
    exportGlobalBackup({ runtime, output: bundle2, includeProfile: true });
    const replan = planGlobalBackupSync({ runtime: deviceB, bundleRoot: bundle2 });
    const profileRecord = replan.records.find(
      (record) => record.profileKey === 'communication.language',
    );
    expect(profileRecord?.action).toBe('conflict');
    expect(profileRecord?.conflictReason).toBe('both-changed');
    expect(() =>
      applyGlobalBackupSync({
        runtime: deviceB,
        bundleRoot: bundle2,
        proposalId: replan.proposalId,
      }),
    ).toThrow(/both-changed/);
  });

  test('shared findings compare by memoryId + contentDigest; semanticDigest is dedupe only', () => {
    const { runtime, root } = globalStorageFixture();
    const shared = seedShared(runtime, 'Version identity is the content digest.');
    const bundleRoot = join(root, 'bundle');
    exportGlobalBackup({ runtime, output: bundleRoot });
    const deviceB = harnessRuntime(join(root, 'device-b'));
    const proposal = planGlobalBackupSync({ runtime: deviceB, bundleRoot });
    applyGlobalBackupSync({ runtime: deviceB, bundleRoot, proposalId: proposal.proposalId });
    // Source updates the same memoryId (same semantic conclusion, new evidence).
    writeGlobalShared(
      runtime,
      {
        kind: 'finding',
        title: 'Shared lesson',
        conclusion: 'Version identity is the content digest.',
        rationale: 'Because devices diverge.',
        application: 'Compare content digests.',
        evidence: ['Updated evidence line.'],
        sourceRefs: ['docs/design/final.md'],
        sourceProject: 'prj_source',
      },
      { log() {}, error() {} },
    );
    const bundle2 = join(root, 'bundle2');
    exportGlobalBackup({ runtime, output: bundle2 });
    const replan = planGlobalBackupSync({ runtime: deviceB, bundleRoot: bundle2 });
    const record = replan.records.find((entry) => entry.memoryId === shared.memoryId);
    expect(record?.action).toBe('update-fast-forward');
    expect(record?.remoteDigest).not.toBe(shared.contentDigest);
    const result = applyGlobalBackupSync({
      runtime: deviceB,
      bundleRoot: bundle2,
      proposalId: replan.proposalId,
    });
    expect(result.status).toBe('complete');
  });
});
