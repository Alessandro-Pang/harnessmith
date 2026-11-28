import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, test } from 'vitest';
import {
  applyProjectBackupSync,
  planProjectBackupSync,
  writeSyncJournal,
} from '../lib/backup/sync/index.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import {
  bindSyncTarget,
  bundleFromDistilled,
  evidenceVariant,
  seedFinding,
  syncFixture,
} from './helpers/backup-sync.js';

test('a conflict journal reports every conflict before stale-proposal recovery', () => {
  const { root, runtime, sourceRoot, targetRoot } = syncFixture();
  const finding = seedFinding(runtime, sourceRoot);
  const path = `distilled/${basename(finding.path)}`;
  const firstBundle = join(root, 'bundle-v1');
  const firstManifest = bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), firstBundle);
  bindSyncTarget(runtime, targetRoot, firstBundle);
  const first = planProjectBackupSync({
    runtime,
    bundleRoot: firstBundle,
    projectRoot: targetRoot,
  });
  writeSyncJournal(runtime.stateRoot, {
    schemaVersion: 1,
    proposalId: first.proposalId,
    bundleId: first.bundleId,
    bundleDigest: first.bundleDigest,
    sourceDigest: first.sourceDigest,
    sourceProjectId: first.sourceProjectId,
    targetProjectRoot: first.targetProjectRoot,
    targetMemoryRoot: first.targetMemoryRoot,
    stagingDigest: first.stagingDigest,
    expiresOn: first.expiresOn,
    status: 'conflict',
    updatedAt: new Date().toISOString(),
    appliedPaths: [],
    conflicts: [{ path, reasonCode: 'both-changed' }],
  });

  writeFileSync(finding.path, evidenceVariant(readFileSync(finding.path, 'utf8'), 'Remote edit.'));
  const secondBundle = join(root, 'bundle-v2');
  bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), secondBundle, {
    projectId: firstManifest.project.projectId,
  });

  expect(() =>
    applyProjectBackupSync({
      runtime,
      bundleRoot: secondBundle,
      projectRoot: targetRoot,
      proposalId: first.proposalId,
    }),
  ).toThrow(new RegExp(`planned with conflicts: ${path} \\(both-changed\\)`));
});
