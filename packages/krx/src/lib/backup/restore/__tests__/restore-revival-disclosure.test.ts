import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  type BundleResourceInput,
  recordPairResources,
  syncFixture,
  writeSyncBundle,
} from '../../../../__tests__/helpers/backup-sync.js';
import { harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { canonicalJsonFile } from '../../../memory/storage/canonical-json.js';
import { profileContentDigest } from '../../../memory/storage/memory-digest.js';
import { newMemoryId } from '../../../memory/storage/memory-identity.js';
import {
  canonicalDeletionControls,
  type DeletionControlEntry,
  type DeletionControlsFile,
  deletionControlDigest,
  type ProfileDeletionControlEntry,
} from '../../bundle/backup-contract.js';
import { canonicalProfileDeletionControls } from '../../bundle/backup-paths.js';
import { planGlobalBackupRestore, planProjectBackupRestore } from '../backup-restore.js';

/**
 * WP7 review item 11: revival disclosure is computed from target-identity
 * coverage. An empty controls file, or controls unrelated to the restored
 * identity categories, never suppress the old-bundle revival risk.
 * Re-review item 3: records and profiles are separate identity categories;
 * profiles require valid non-empty profileControls, never record controls.
 */
function controlsFile(
  entries: DeletionControlEntry[],
  profileControls: ProfileDeletionControlEntry[] = [],
): string {
  const file: DeletionControlsFile = {
    format: 'kyrbis-deletion-controls',
    schemaVersion: 2,
    kind: 'deletion-controls',
    controls: canonicalDeletionControls(entries),
    ...(profileControls.length > 0
      ? { profileControls: canonicalProfileDeletionControls(profileControls) }
      : {}),
    controlDigest: '',
  };
  file.controlDigest = deletionControlDigest(file);
  return canonicalJsonFile(file);
}

function profileResource(key = 'engineering.module-boundary'): BundleResourceInput {
  const base = {
    schemaVersion: 2 as const,
    key,
    value: 'Prefers decoupled modules',
    evidence: 'explicit' as const,
    confidence: 'high' as const,
    sourceRef: 'test:fixture',
    createdAt: '2026-11-30T00:00:00.000Z',
    updatedAt: '2026-11-30T00:00:00.000Z',
  };
  const contentDigest = profileContentDigest({ ...base, revision: 0 });
  return { path: `profiles/${key}.json`, content: canonicalJsonFile({ ...base, contentDigest }) };
}

function profileControl(key = 'communication.language'): ProfileDeletionControlEntry {
  return {
    key,
    contentDigest: `sha256:${'d'.repeat(64)}`,
    deletedAt: '2026-11-30T00:00:00.000Z',
  };
}

function controlEntry(
  namespace: DeletionControlEntry['namespace'],
  memoryId: string,
): DeletionControlEntry {
  return {
    namespace,
    memoryId,
    typedIdentity: { type: 'finding', kind: 'distilled' },
    contentDigest: `sha256:${'c'.repeat(64)}`,
    deletedAt: '2026-11-30T00:00:00.000Z',
  };
}

describe('restore revival disclosure coverage', () => {
  test('an empty controls file keeps the revival risk disclosed', () => {
    const { root } = syncFixture();
    const namespace = 'global';
    const pair = recordPairResources(namespace, newMemoryId());
    const bundleRoot = join(root, 'bundle-empty-controls');
    writeSyncBundle(
      bundleRoot,
      [...pair, { path: 'control/deletions.json', content: controlsFile([]) }],
      { scope: 'global' },
    );
    const targetRuntime = harnessRuntime(join(root, 'restore-device'), {
      projectMemoryStore: join(root, 'restore-store'),
    });
    const proposal = planGlobalBackupRestore({ runtime: targetRuntime, bundleRoot });
    expect(proposal.revivalDisclosure).toBeTruthy();
  });

  test('controls unrelated to the restored identity categories keep the disclosure', () => {
    const { root } = syncFixture();
    // The bundle restores shared findings, but its controls only attest
    // personal-global deletions: the shared target identity space is uncovered.
    const pair = recordPairResources('global:shared', newMemoryId());
    const bundleRoot = join(root, 'bundle-unrelated-controls');
    writeSyncBundle(
      bundleRoot,
      [
        ...pair,
        {
          path: 'control/deletions.json',
          content: controlsFile([controlEntry('global', newMemoryId())]),
        },
      ],
      { scope: 'global' },
    );
    const targetRuntime = harnessRuntime(join(root, 'restore-device'), {
      projectMemoryStore: join(root, 'restore-store'),
    });
    const proposal = planGlobalBackupRestore({ runtime: targetRuntime, bundleRoot });
    expect(proposal.revivalDisclosure).toBeTruthy();
  });

  test('controls covering the restored categories suppress the disclosure', () => {
    const { root } = syncFixture();
    const pair = recordPairResources('global:shared', newMemoryId());
    const bundleRoot = join(root, 'bundle-covered');
    writeSyncBundle(
      bundleRoot,
      [
        ...pair,
        {
          path: 'control/deletions.json',
          content: controlsFile([controlEntry('global:shared', newMemoryId())]),
        },
      ],
      { scope: 'global' },
    );
    const targetRuntime = harnessRuntime(join(root, 'restore-device'), {
      projectMemoryStore: join(root, 'restore-store'),
    });
    const proposal = planGlobalBackupRestore({ runtime: targetRuntime, bundleRoot });
    expect(proposal.revivalDisclosure).toBeNull();
  });

  test('a project bundle with empty controls keeps the disclosure', () => {
    const { root } = syncFixture();
    const projectId = 'prj_00000000-0000-0000-0000-000000000000';
    const namespace = `project:${projectId}` as const;
    const pair = recordPairResources(namespace, newMemoryId());
    const bundleRoot = join(root, 'project-empty-controls');
    writeSyncBundle(
      bundleRoot,
      [...pair, { path: 'control/deletions.json', content: controlsFile([]) }],
      { projectId },
    );
    const targetRuntime = harnessRuntime(join(root, 'restore-device'), {
      projectMemoryStore: join(root, 'restore-store'),
    });
    const targetRoot = join(root, 'fresh-device');
    mkdirSync(targetRoot, { recursive: true });
    const proposal = planProjectBackupRestore({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    expect(proposal.revivalDisclosure).toBeTruthy();
  });

  test('a profile-only bundle with valid profile tombstones suppresses the disclosure', () => {
    const { root } = syncFixture();
    const bundleRoot = join(root, 'bundle-profile-covered');
    writeSyncBundle(
      bundleRoot,
      [
        profileResource(),
        { path: 'control/deletions.json', content: controlsFile([], [profileControl()]) },
      ],
      { scope: 'global', includeProfile: true },
    );
    const targetRuntime = harnessRuntime(join(root, 'restore-device'));
    const proposal = planGlobalBackupRestore({ runtime: targetRuntime, bundleRoot });
    expect(proposal.records.some((record) => record.kind === 'profile')).toBe(true);
    expect(proposal.revivalDisclosure).toBeNull();
  });

  test('a profile-only bundle without controls keeps the disclosure', () => {
    const { root } = syncFixture();
    const bundleRoot = join(root, 'bundle-profile-no-controls');
    writeSyncBundle(bundleRoot, [profileResource()], { scope: 'global', includeProfile: true });
    const targetRuntime = harnessRuntime(join(root, 'restore-device'));
    const proposal = planGlobalBackupRestore({ runtime: targetRuntime, bundleRoot });
    expect(proposal.revivalDisclosure).toBeTruthy();
  });

  test('record-only controls never cover a restored profile', () => {
    const { root } = syncFixture();
    const bundleRoot = join(root, 'bundle-profile-record-controls');
    writeSyncBundle(
      bundleRoot,
      [
        profileResource(),
        {
          path: 'control/deletions.json',
          content: controlsFile([controlEntry('global', newMemoryId())]),
        },
      ],
      { scope: 'global', includeProfile: true },
    );
    const targetRuntime = harnessRuntime(join(root, 'restore-device'));
    const proposal = planGlobalBackupRestore({ runtime: targetRuntime, bundleRoot });
    expect(proposal.revivalDisclosure).toBeTruthy();
  });

  test('a mixed record+profile bundle missing profile controls keeps the disclosure', () => {
    const { root } = syncFixture();
    const bundleRoot = join(root, 'bundle-mixed-missing-profile-controls');
    writeSyncBundle(
      bundleRoot,
      [
        ...recordPairResources('global', newMemoryId()),
        profileResource(),
        {
          path: 'control/deletions.json',
          content: controlsFile([controlEntry('global', newMemoryId())]),
        },
      ],
      { scope: 'global', includeProfile: true },
    );
    const targetRuntime = harnessRuntime(join(root, 'restore-device'));
    const proposal = planGlobalBackupRestore({ runtime: targetRuntime, bundleRoot });
    expect(proposal.records.some((record) => record.kind === 'record')).toBe(true);
    expect(proposal.records.some((record) => record.kind === 'profile')).toBe(true);
    expect(proposal.revivalDisclosure).toBeTruthy();
  });

  test('a mixed bundle with record and profile coverage suppresses the disclosure', () => {
    const { root } = syncFixture();
    const bundleRoot = join(root, 'bundle-mixed-covered');
    writeSyncBundle(
      bundleRoot,
      [
        ...recordPairResources('global', newMemoryId()),
        profileResource(),
        {
          path: 'control/deletions.json',
          content: controlsFile([controlEntry('global', newMemoryId())], [profileControl()]),
        },
      ],
      { scope: 'global', includeProfile: true },
    );
    const targetRuntime = harnessRuntime(join(root, 'restore-device'));
    const proposal = planGlobalBackupRestore({ runtime: targetRuntime, bundleRoot });
    expect(proposal.revivalDisclosure).toBeNull();
  });

  test('a profile-only bundle with an empty controls file keeps the disclosure', () => {
    const { root } = syncFixture();
    const bundleRoot = join(root, 'bundle-profile-empty-controls');
    writeSyncBundle(
      bundleRoot,
      [profileResource(), { path: 'control/deletions.json', content: controlsFile([]) }],
      { scope: 'global', includeProfile: true },
    );
    const targetRuntime = harnessRuntime(join(root, 'restore-device'));
    const proposal = planGlobalBackupRestore({ runtime: targetRuntime, bundleRoot });
    expect(proposal.revivalDisclosure).toBeTruthy();
  });
});
