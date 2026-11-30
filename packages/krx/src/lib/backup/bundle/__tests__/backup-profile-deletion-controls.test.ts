import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { recordPairResources, writeSyncBundle } from '../../../../__tests__/helpers/backup-sync.js';
import { harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { globalStorageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { isRegisteredDimension } from '../../../memory/profile/dimension-registry.js';
import { reconcileProfileEntry } from '../../../memory/profile/profile-store.js';
import { canonicalJsonFile } from '../../../memory/storage/canonical-json.js';
import { newMemoryId } from '../../../memory/storage/memory-identity.js';
import { openStorageDb } from '../../../memory/storage/storage-db.js';
import { withStorageTransaction } from '../../../memory/storage/storage-transaction.js';
import { applyForget } from '../../forget/forget-apply.js';
import { planForget } from '../../forget/forget-plan.js';
import { applyGlobalBackupSync, planGlobalBackupSync } from '../../sync/index.js';
import { readDeletionControl } from '../../sync/sync-controls.js';
import {
  type DeletionControlsFile,
  deletionControlDigest,
  inspectProjectBackup,
  type ProfileDeletionControlEntry,
  parseDeletionControls,
} from '../backup-contract.js';
import { exportGlobalBackup } from '../backup-export.js';
import {
  assertCanonicalProfileControls,
  canonicalProfileDeletionControls,
  sha256Bytes,
} from '../backup-paths.js';

/**
 * Multi-control coverage for canonicalProfileDeletionControls: the canonical
 * sort comparator only executes with two or more profile tombstones. These
 * tests drive shuffled registered dimensions through the real controls
 * serialize/parse/inspection/ingest paths, never an empty or single-entry call.
 */
const shuffledKeys = [
  'personal.work-style',
  'communication.status-summary',
  'engineering.library-preference',
  'communication.conclusion-first',
];
const canonicalKeys = [
  'communication.conclusion-first',
  'communication.status-summary',
  'engineering.library-preference',
  'personal.work-style',
];

function profileControl(key: string, index: number): ProfileDeletionControlEntry {
  return {
    key,
    contentDigest: `sha256:${index.toString(16).padStart(64, '0')}`,
    deletedAt: '2026-11-30T00:00:00.000Z',
  };
}

function controlsFileWith(profileControls: ProfileDeletionControlEntry[]): DeletionControlsFile {
  const file: DeletionControlsFile = {
    format: 'kyrbis-deletion-controls',
    schemaVersion: 2,
    kind: 'deletion-controls',
    controls: [],
    ...(profileControls.length > 0 ? { profileControls } : {}),
    controlDigest: '',
  };
  file.controlDigest = deletionControlDigest(file);
  return file;
}

function controlsResource(file: DeletionControlsFile) {
  const content = canonicalJsonFile(file);
  return {
    path: 'control/deletions.json',
    role: 'deletion-controls' as const,
    encoding: 'utf8' as const,
    bytes: Buffer.byteLength(content, 'utf8'),
    sha256: sha256Bytes(Buffer.from(content, 'utf8')),
    content,
  };
}

describe('canonical profile deletion controls', () => {
  test('sorts multiple shuffled registered dimensions without mutating the input', () => {
    expect(shuffledKeys.every((key) => isRegisteredDimension(key))).toBe(true);
    const input = shuffledKeys.map((key, index) => profileControl(key, index));
    const snapshot = structuredClone(input);
    const sorted = canonicalProfileDeletionControls(input);
    expect(sorted.map((control) => control.key)).toEqual(canonicalKeys);
    expect(input).toEqual(snapshot);
    expect(sorted).not.toBe(input);
    // Sorting reorders the same entries; identities are never copied or lost.
    for (const entry of sorted) {
      expect(input.some((original) => original === entry)).toBe(true);
    }
    assertCanonicalProfileControls(sorted);
  });

  test('assertCanonicalProfileControls rejects shuffled order and duplicate identities', () => {
    const shuffled = shuffledKeys.map((key, index) => profileControl(key, index));
    expect(() => assertCanonicalProfileControls(shuffled)).toThrow(/not canonically ordered/);
    const duplicated = canonicalProfileDeletionControls([
      profileControl('communication.language', 0),
      profileControl('communication.language', 1),
    ]);
    expect(() => assertCanonicalProfileControls(duplicated)).toThrow(
      /Duplicate profile deletion control identity: communication\.language/,
    );
  });

  test('multiple tombstones round-trip through the real controls serializer and parser', () => {
    const shuffled = shuffledKeys.map((key, index) => profileControl(key, index));
    const file = controlsFileWith(canonicalProfileDeletionControls(shuffled));
    const parsed = parseDeletionControls(controlsResource(file));
    expect(parsed.profileControls?.map((control) => control.key)).toEqual(canonicalKeys);
    expect(parsed.profileControls).toEqual(file.profileControls);
    expect(parsed.controlDigest).toBe(file.controlDigest);
    assertCanonicalProfileControls(parsed.profileControls ?? []);
    // A canonically encoded, digest-valid file with shuffled profile controls
    // still fails closed at the canonical-order gate.
    const shuffledFile = controlsFileWith(shuffled);
    expect(() => parseDeletionControls(controlsResource(shuffledFile))).toThrow(
      /not canonically ordered/,
    );
  });

  test('full bundle inspection accepts canonical multi-controls and rejects shuffled ones', () => {
    const { root } = globalStorageFixture();
    const pair = recordPairResources('global:shared', newMemoryId());
    const shuffled = shuffledKeys.map((key, index) => profileControl(key, index));
    const canonicalBundle = join(root, 'bundle-canonical-controls');
    writeSyncBundle(
      canonicalBundle,
      [...pair, controlsResource(controlsFileWith(canonicalProfileDeletionControls(shuffled)))],
      { scope: 'global' },
    );
    const inspected = inspectProjectBackup(canonicalBundle);
    const resource = inspected.resources.find((entry) => entry.role === 'deletion-controls');
    if (!resource) throw new Error('Expected a deletion-controls resource');
    const parsed = parseDeletionControls(resource);
    expect(parsed.profileControls?.map((control) => control.key)).toEqual(canonicalKeys);

    const shuffledBundle = join(root, 'bundle-shuffled-controls');
    writeSyncBundle(shuffledBundle, [...pair, controlsResource(controlsFileWith(shuffled))], {
      scope: 'global',
    });
    expect(() => inspectProjectBackup(shuffledBundle)).toThrow(/not canonically ordered/);
  });

  test('forgetting multiple dimensions serializes canonical controls that ingest per key', () => {
    const { runtime: source, root } = globalStorageFixture();
    const seedKeys = [
      'personal.work-style',
      'communication.language',
      'engineering.library-preference',
    ];
    withStorageTransaction(source, 'global', ({ db, now }) => {
      for (const key of seedKeys) {
        const result = reconcileProfileEntry(
          db,
          {
            key,
            value: `Fixture conclusion for ${key}`,
            evidence: 'explicit',
            confidence: 'high',
            sourceRef: 'test:multi-profile-controls',
          },
          now,
        );
        if (result.action === 'blocked' || result.action === 'conflict') {
          throw new Error(`Profile seed failed for ${key}`);
        }
      }
    });
    const bundle1 = join(root, 'bundle-profiles');
    exportGlobalBackup({ runtime: source, output: bundle1, includeProfile: true });
    const target = harnessRuntime(join(root, 'device-b'));
    const first = planGlobalBackupSync({ runtime: target, bundleRoot: bundle1 });
    expect(first.conflicts).toEqual([]);
    applyGlobalBackupSync({ runtime: target, bundleRoot: bundle1, proposalId: first.proposalId });

    // Forget three dimensions in non-canonical order: buildTombstones must
    // serialize them canonically through canonicalProfileDeletionControls.
    const forgetKeys = [
      'personal.work-style',
      'engineering.library-preference',
      'communication.language',
    ];
    const plan = planForget(target, undefined, { profileKeys: forgetKeys });
    expect(plan.conflicts).toEqual([]);
    const forgotten = applyForget({
      runtime: target,
      request: { profileKeys: forgetKeys },
      proposalId: plan.proposalId,
    });
    expect(forgotten.status).toBe('complete');
    expect(forgotten.tombstones).toBe(3);

    const bundle2 = join(root, 'bundle-tombstones');
    exportGlobalBackup({ runtime: target, output: bundle2, includeProfile: false });
    const inspected = inspectProjectBackup(bundle2);
    const resource = inspected.resources.find((entry) => entry.role === 'deletion-controls');
    if (!resource) throw new Error('Expected tombstones in the exported bundle');
    const file = parseDeletionControls(resource);
    const expectedOrder = [...forgetKeys].sort((left, right) => left.localeCompare(right));
    expect(file.profileControls?.map((control) => control.key)).toEqual(expectedOrder);

    // A fresh device ingests every tombstone with its per-key identity intact.
    const deviceC = harnessRuntime(join(root, 'device-c'));
    const ingestPlan = planGlobalBackupSync({ runtime: deviceC, bundleRoot: bundle2 });
    expect(ingestPlan.conflicts).toEqual([]);
    expect(ingestPlan.controls?.profileEntries.map((entry) => entry.key)).toEqual(expectedOrder);
    const ingested = applyGlobalBackupSync({
      runtime: deviceC,
      bundleRoot: bundle2,
      proposalId: ingestPlan.proposalId,
    });
    expect(ingested.controls?.status).toBe('ingested');
    const db = openStorageDb(deviceC.memoryHome, { readOnly: true });
    try {
      for (const entry of file.profileControls ?? []) {
        const row = readDeletionControl(db, 'global', entry.key);
        expect(row?.content_digest).toBe(entry.contentDigest);
        expect(row?.typed_identity).toBe('{"kind":"profile"}');
        expect(row?.proposal_id).toBe(ingestPlan.proposalId);
      }
    } finally {
      db.close();
    }
  });
});
