import { linkSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, test } from 'vitest';
import { planProjectBackupSync } from '../lib/backup/sync/index.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import {
  bindSyncTarget,
  bundleFromDistilled,
  seedFinding,
  syncFixture,
} from './helpers/backup-sync.js';

test('unsafe-target: hardlinked local targets fail closed', () => {
  const { root, runtime, sourceRoot, targetRoot } = syncFixture();
  const finding = seedFinding(runtime, sourceRoot);
  const path = `distilled/${basename(finding.path)}`;
  const bundleRoot = join(root, 'bundle');
  bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), bundleRoot);
  const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
  const target = join(targetMemoryRoot, path);
  mkdirSync(join(targetMemoryRoot, 'distilled'), { recursive: true });
  writeFileSync(target, readFileSync(finding.path, 'utf8'));
  linkSync(target, join(root, 'shared-hardlink.md'));
  const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
  expect(proposal.conflicts).toEqual([{ path: target, reasonCode: 'unsafe-target' }]);
});
