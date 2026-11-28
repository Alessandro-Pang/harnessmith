import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  applyProjectBackupSync,
  planProjectBackupSync,
  readSyncBase,
  type SyncProposal,
} from '../lib/backup/sync/index.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import type { Runtime } from '../types.js';
import {
  bindSyncTarget,
  bundleFromDistilled,
  evidenceVariant,
  seedExperience,
  seedFinding,
  syncFixture,
  writeSyncBundle,
} from './helpers/backup-sync.js';

function resourceFor(proposal: SyncProposal, path: string) {
  const resource = proposal.resources.find((candidate) => candidate.path === path);
  if (!resource) throw new Error(`Expected a proposal resource for ${path}`);
  return resource;
}

function syncOnce(runtime: Runtime, bundleRoot: string, projectRoot: string) {
  const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot });
  expect(proposal.conflicts).toEqual([]);
  return applyProjectBackupSync({
    runtime,
    bundleRoot,
    projectRoot,
    proposalId: proposal.proposalId,
  });
}

describe('backup sync conflict matrix', () => {
  test('create: missing local without base creates the durable document', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), bundleRoot);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    const resource = resourceFor(proposal, `distilled/${basename(finding.path)}`);
    expect(resource.action).toBe('create');
    expect(resource.baseDigest).toBeNull();
    expect(resource.localDigest).toBeNull();
    syncOnce(runtime, bundleRoot, targetRoot);
    expect(readFileSync(join(targetMemoryRoot, resource.path), 'utf8')).toBe(
      readFileSync(finding.path, 'utf8'),
    );
    const base = readSyncBase(runtime.stateRoot, targetRoot);
    expect(base?.entries[resource.path]?.sha256).toBe(resource.sourceDigest);
  });

  test('already-present: identical content is a no-op regardless of base', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), bundleRoot);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
    syncOnce(runtime, bundleRoot, targetRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([]);
    expect(proposal.resources.every((resource) => resource.action === 'already-present')).toBe(
      true,
    );
    const target = join(targetMemoryRoot, proposal.resources[0]?.path as string);
    const before = readFileSync(target, 'utf8');
    const result = applyProjectBackupSync({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(result.appliedPaths).toEqual([]);
    expect(result.alreadyPresentPaths).toHaveLength(1);
    expect(readFileSync(target, 'utf8')).toBe(before);
  });

  test('update-fast-forward: local equals base and remote changed', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const path = `distilled/${basename(finding.path)}`;
    const firstBundle = join(root, 'bundle-v1');
    const firstManifest = bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), firstBundle);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, firstBundle);
    syncOnce(runtime, firstBundle, targetRoot);
    seedFinding(runtime, sourceRoot, {
      evidence: ['A second device verified the same conclusion.'],
    });
    const secondBundle = join(root, 'bundle-v2');
    bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), secondBundle, {
      projectId: firstManifest.project.projectId,
    });
    const proposal = planProjectBackupSync({
      runtime,
      bundleRoot: secondBundle,
      projectRoot: targetRoot,
    });
    const resource = resourceFor(proposal, path);
    expect(resource.action).toBe('update-fast-forward');
    expect(resource.baseDigest).not.toBe(resource.sourceDigest);
    expect(resource.localDigest).toBe(resource.baseDigest);
    syncOnce(runtime, secondBundle, targetRoot);
    expect(readFileSync(join(targetMemoryRoot, path), 'utf8')).toBe(
      readFileSync(finding.path, 'utf8'),
    );
  });

  test('local-ahead: remote equals base and local changed is never overwritten', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const path = `distilled/${basename(finding.path)}`;
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), bundleRoot);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
    syncOnce(runtime, bundleRoot, targetRoot);
    seedFinding(runtime, targetRoot, {
      evidence: ['Local-only evidence stays ahead of the remote.'],
    });
    const localContent = readFileSync(join(targetMemoryRoot, path), 'utf8');
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([]);
    expect(resourceFor(proposal, path).action).toBe('local-ahead');
    const result = applyProjectBackupSync({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(result.appliedPaths).toEqual([]);
    expect(result.localAheadPaths).toEqual([path]);
    expect(readFileSync(join(targetMemoryRoot, path), 'utf8')).toBe(localContent);
    expect(readSyncBase(runtime.stateRoot, targetRoot)?.entries[path]?.sha256).not.toBe(
      resourceFor(proposal, path).localDigest,
    );
  });

  test('both-changed: divergent local and remote content blocks the project', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const path = `distilled/${basename(finding.path)}`;
    const firstBundle = join(root, 'bundle-v1');
    const firstManifest = bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), firstBundle);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, firstBundle);
    syncOnce(runtime, firstBundle, targetRoot);
    seedFinding(runtime, targetRoot, { evidence: ['Local divergence.'] });
    seedFinding(runtime, sourceRoot, { evidence: ['Remote divergence.'] });
    const secondBundle = join(root, 'bundle-v2');
    bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), secondBundle, {
      projectId: firstManifest.project.projectId,
    });
    const proposal = planProjectBackupSync({
      runtime,
      bundleRoot: secondBundle,
      projectRoot: targetRoot,
    });
    expect(proposal.conflicts).toEqual([
      { path: join(targetMemoryRoot, path), reasonCode: 'both-changed' },
    ]);
    const localContent = readFileSync(join(targetMemoryRoot, path), 'utf8');
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot: secondBundle,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/both-changed/);
    expect(readFileSync(join(targetMemoryRoot, path), 'utf8')).toBe(localContent);
  });

  test('local-untracked: unregistered different local content blocks create', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const path = `distilled/${basename(finding.path)}`;
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), bundleRoot);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
    const target = join(targetMemoryRoot, path);
    mkdirSync(join(targetMemoryRoot, 'distilled'), { recursive: true });
    writeFileSync(
      target,
      evidenceVariant(readFileSync(finding.path, 'utf8'), 'Untracked local history.'),
    );
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([{ path: target, reasonCode: 'local-untracked' }]);
  });

  test('local-deleted: base-tracked local deletion is a conflict, never a silent recreate', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const path = `distilled/${basename(finding.path)}`;
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), bundleRoot);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
    syncOnce(runtime, bundleRoot, targetRoot);
    rmSync(join(targetMemoryRoot, path));
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([
      { path: join(targetMemoryRoot, path), reasonCode: 'local-deleted' },
    ]);
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/local-deleted/);
    expect(existsSync(join(targetMemoryRoot, path))).toBe(false);
  });

  test('remote-deleted: remote removal never deletes local content', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const experience = seedExperience(runtime, sourceRoot);
    const removedPath = `distilled/${basename(experience.path)}`;
    const firstBundle = join(root, 'bundle-v1');
    const firstManifest = bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), firstBundle);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, firstBundle);
    syncOnce(runtime, firstBundle, targetRoot);
    rmSync(experience.path);
    const secondBundle = join(root, 'bundle-v2');
    bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), secondBundle, {
      projectId: firstManifest.project.projectId,
    });
    const proposal = planProjectBackupSync({
      runtime,
      bundleRoot: secondBundle,
      projectRoot: targetRoot,
    });
    expect(proposal.conflicts).toEqual([
      { path: join(targetMemoryRoot, removedPath), reasonCode: 'remote-deleted' },
    ]);
    expect(resourceFor(proposal, `distilled/${basename(finding.path)}`).action).toBe(
      'already-present',
    );
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot: secondBundle,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/remote-deleted/);
    expect(existsSync(join(targetMemoryRoot, removedPath))).toBe(true);
  });

  test('remote-deleted with local also absent is a no-op and keeps the base entry', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    seedFinding(runtime, sourceRoot);
    const experience = seedExperience(runtime, sourceRoot);
    const removedPath = `distilled/${basename(experience.path)}`;
    const firstBundle = join(root, 'bundle-v1');
    const firstManifest = bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), firstBundle);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, firstBundle);
    syncOnce(runtime, firstBundle, targetRoot);
    rmSync(experience.path);
    rmSync(join(targetMemoryRoot, removedPath));
    const secondBundle = join(root, 'bundle-v2');
    bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), secondBundle, {
      projectId: firstManifest.project.projectId,
    });
    const proposal = planProjectBackupSync({
      runtime,
      bundleRoot: secondBundle,
      projectRoot: targetRoot,
    });
    expect(proposal.conflicts).toEqual([]);
    syncOnce(runtime, secondBundle, targetRoot);
    expect(readSyncBase(runtime.stateRoot, targetRoot)?.entries[removedPath]).toBeDefined();
  });

  test('identity-duplicate: one identity at two bundle paths never creates a second document', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const original = readFileSync(finding.path, 'utf8');
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, [
      { path: `distilled/${basename(finding.path)}`, content: original },
      {
        path: 'distilled/renamed-copy.md',
        content: evidenceVariant(original, 'A renamed second copy.'),
      },
    ]);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts.map((conflict) => conflict.reasonCode)).toEqual([
      'identity-duplicate',
      'identity-duplicate',
    ]);
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/identity-duplicate/);
    expect(existsSync(join(targetMemoryRoot, 'distilled', 'renamed-copy.md'))).toBe(false);
  });

  test('identity-duplicate: an existing local identity at another path blocks a renamed remote', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const originalPath = `distilled/${basename(finding.path)}`;
    const original = readFileSync(finding.path, 'utf8');
    const firstBundle = join(root, 'bundle-v1');
    const firstManifest = writeSyncBundle(firstBundle, [{ path: originalPath, content: original }]);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, firstBundle);
    syncOnce(runtime, firstBundle, targetRoot);
    const secondBundle = join(root, 'bundle-v2');
    writeSyncBundle(
      secondBundle,
      [
        { path: originalPath, content: original },
        {
          path: 'distilled/renamed-remote.md',
          content: evidenceVariant(original, 'Remote rename with new evidence.'),
        },
      ],
      { projectId: firstManifest.project.projectId },
    );
    const proposal = planProjectBackupSync({
      runtime,
      bundleRoot: secondBundle,
      projectRoot: targetRoot,
    });
    expect(proposal.conflicts).toEqual([
      {
        path: join(targetMemoryRoot, 'distilled', 'renamed-remote.md'),
        reasonCode: 'identity-duplicate',
      },
    ]);
    expect(resourceFor(proposal, originalPath).action).toBe('already-present');
  });

  test('path-collision: case-variant local paths block create on any filesystem', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const path = `distilled/${basename(finding.path)}`;
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), bundleRoot);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
    const caseVariant = join(
      targetMemoryRoot,
      'distilled',
      `${basename(finding.path).replace(/\.md$/, '').toUpperCase()}.md`,
    );
    mkdirSync(join(targetMemoryRoot, 'distilled'), { recursive: true });
    writeFileSync(caseVariant, readFileSync(finding.path, 'utf8'));
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([
      { path: join(targetMemoryRoot, path), reasonCode: 'path-collision' },
    ]);
  });

  test('remote-alias-conflict: a same-projectId binding still checks every source alias owner', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const path = `distilled/${basename(finding.path)}`;
    const original = readFileSync(finding.path, 'utf8');
    const firstBundle = join(root, 'bundle-v1');
    const firstManifest = writeSyncBundle(firstBundle, [{ path, content: original }]);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, firstBundle);
    syncOnce(runtime, firstBundle, targetRoot);

    const otherRoot = join(root, 'other-project');
    mkdirSync(otherRoot, { recursive: true });
    const otherBundle = join(root, 'bundle-other');
    writeSyncBundle(otherBundle, [{ path, content: original }], {
      remoteAliases: ['github.com/other/claimed-repo'],
    });
    bindSyncTarget(runtime, otherRoot, otherBundle);
    syncOnce(runtime, otherBundle, otherRoot);

    const secondBundle = join(root, 'bundle-v2');
    writeSyncBundle(
      secondBundle,
      [{ path, content: evidenceVariant(original, 'Second device evidence.') }],
      {
        projectId: firstManifest.project.projectId,
        remoteAliases: ['github.com/other/claimed-repo'],
      },
    );
    const proposal = planProjectBackupSync({
      runtime,
      bundleRoot: secondBundle,
      projectRoot: targetRoot,
    });
    expect(proposal.conflicts).toEqual([{ path: targetRoot, reasonCode: 'remote-alias-conflict' }]);
    const localBefore = readFileSync(join(targetMemoryRoot, path), 'utf8');
    const baseBefore = readSyncBase(runtime.stateRoot, targetRoot);
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot: secondBundle,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/remote-alias-conflict/);
    expect(readFileSync(join(targetMemoryRoot, path), 'utf8')).toBe(localBefore);
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toEqual(baseBefore);
  });

  test('apply revalidates alias ownership inside the lock before any write', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const path = `distilled/${basename(finding.path)}`;
    const original = readFileSync(finding.path, 'utf8');
    const firstBundle = join(root, 'bundle-v1');
    const firstManifest = writeSyncBundle(firstBundle, [{ path, content: original }]);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, firstBundle);
    syncOnce(runtime, firstBundle, targetRoot);

    const secondBundle = join(root, 'bundle-v2');
    writeSyncBundle(
      secondBundle,
      [{ path, content: evidenceVariant(original, 'Late alias evidence.') }],
      {
        projectId: firstManifest.project.projectId,
        remoteAliases: ['github.com/late/claimed-repo'],
      },
    );
    const proposal = planProjectBackupSync({
      runtime,
      bundleRoot: secondBundle,
      projectRoot: targetRoot,
    });
    expect(proposal.conflicts).toEqual([]);

    const otherRoot = join(root, 'other-project');
    mkdirSync(otherRoot, { recursive: true });
    const otherBundle = join(root, 'bundle-other');
    writeSyncBundle(otherBundle, [{ path, content: original }], {
      remoteAliases: ['github.com/late/claimed-repo'],
    });
    bindSyncTarget(runtime, otherRoot, otherBundle);
    syncOnce(runtime, otherBundle, otherRoot);

    const localBefore = readFileSync(join(targetMemoryRoot, path), 'utf8');
    const baseBefore = readSyncBase(runtime.stateRoot, targetRoot);
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot: secondBundle,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/remote-alias-conflict/);
    expect(readFileSync(join(targetMemoryRoot, path), 'utf8')).toBe(localBefore);
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toEqual(baseBefore);
  });

  test('aliases owned by the bound project itself never conflict', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const path = `distilled/${basename(finding.path)}`;
    const original = readFileSync(finding.path, 'utf8');
    const firstBundle = join(root, 'bundle-v1');
    const firstManifest = writeSyncBundle(firstBundle, [{ path, content: original }], {
      remoteAliases: ['github.com/same/owned-repo'],
    });
    bindSyncTarget(runtime, targetRoot, firstBundle);
    syncOnce(runtime, firstBundle, targetRoot);
    const secondBundle = join(root, 'bundle-v2');
    writeSyncBundle(
      secondBundle,
      [{ path, content: evidenceVariant(original, 'Same-owner evidence.') }],
      {
        projectId: firstManifest.project.projectId,
        remoteAliases: ['github.com/same/owned-repo'],
      },
    );
    const proposal = planProjectBackupSync({
      runtime,
      bundleRoot: secondBundle,
      projectRoot: targetRoot,
    });
    expect(proposal.conflicts).toEqual([]);
    syncOnce(runtime, secondBundle, targetRoot);
  });
});
