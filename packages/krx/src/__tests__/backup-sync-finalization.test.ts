import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  applyProjectBackupSync,
  planProjectBackupSync,
  readSyncBase,
  readSyncJournal,
  type SyncJournal,
  writeSyncJournal,
} from '../lib/backup/sync/index.js';
import { armSyncTestFault, clearSyncTestFaults } from '../lib/backup/sync/sync-test-faults.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { readProjectBinding } from '../lib/memory/project/project-registry-files.js';
import {
  bindSyncTarget,
  bundleFromDistilled,
  evidenceVariant,
  readJson,
  seedFinding,
  syncFixture,
  writeSyncBundle,
} from './helpers/backup-sync.js';

afterEach(() => {
  clearSyncTestFaults();
});

function journalOf(stateRoot: string, proposalId: string): SyncJournal {
  const journal = readSyncJournal(stateRoot, proposalId);
  if (!journal) throw new Error('Expected a sync journal');
  return journal;
}

function preImageDir(stateRoot: string, proposalId: string): string {
  return join(stateRoot, 'project-backup', 'sync', 'pre-images', proposalId.replace('sha256:', ''));
}

function setupDurableSync() {
  const fixture = syncFixture();
  const { root, runtime, sourceRoot, targetRoot } = fixture;
  const finding = seedFinding(runtime, sourceRoot);
  const path = `distilled/${basename(finding.path)}`;
  const bundleRoot = join(root, 'bundle');
  const manifest = bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), bundleRoot);
  const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
  const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
  expect(proposal.conflicts).toEqual([]);
  const target = join(targetMemoryRoot, path);
  const sourceContent = readFileSync(finding.path, 'utf8');
  const applyOptions = {
    runtime,
    bundleRoot,
    projectRoot: targetRoot,
    proposalId: proposal.proposalId,
  };
  return {
    ...fixture,
    path,
    bundleRoot,
    manifest,
    proposal,
    target,
    targetMemoryRoot,
    sourceContent,
    applyOptions,
  };
}

describe('backup sync finalization recovery', () => {
  test('base write failure leaves recoverable partially-applied content, not a dead pending', () => {
    const {
      runtime,
      targetRoot,
      path,
      proposal,
      target,
      targetMemoryRoot,
      sourceContent,
      applyOptions,
    } = setupDurableSync();
    armSyncTestFault('write-sync-base');
    expect(() => applyProjectBackupSync(applyOptions)).toThrow(/finalization/i);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('partially-applied');
    expect(readFileSync(target, 'utf8')).toBe(sourceContent);
    expect(existsSync(join(targetMemoryRoot, 'core.md'))).toBe(true);
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toBeUndefined();
    expect(
      readJson<{ exists: boolean; base: unknown }>(
        join(preImageDir(runtime.stateRoot, proposal.proposalId), 'base.json'),
      ),
    ).toEqual({ exists: false, base: null });

    const mtimeBefore = statSync(target).mtimeMs;
    const result = applyProjectBackupSync(applyOptions);
    expect(result.appliedPaths).toEqual([path]);
    expect(result.status).toBe('complete');
    expect(statSync(target).mtimeMs).toBe(mtimeBefore);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('complete');
    expect(readSyncBase(runtime.stateRoot, targetRoot)?.entries[path]?.sha256).toBe(
      proposal.resources[0]?.sourceDigest,
    );
  });

  test('binding failure after the base write is recoverable with the same proposal', () => {
    const { runtime, targetRoot, path, proposal, target, sourceContent, applyOptions } =
      setupDurableSync();
    armSyncTestFault('ensure-project-binding');
    expect(() => applyProjectBackupSync(applyOptions)).toThrow(/finalization/i);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('partially-applied');
    expect(readFileSync(target, 'utf8')).toBe(sourceContent);
    expect(readSyncBase(runtime.stateRoot, targetRoot)?.entries[path]?.sha256).toBe(
      proposal.resources[0]?.sourceDigest,
    );

    const result = applyProjectBackupSync(applyOptions);
    expect(result.status).toBe('complete');
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('complete');
    expect(readProjectBinding(runtime.stateRoot, targetRoot)?.projectId).toBe(
      proposal.sourceProjectId,
    );
  });

  test('complete-journal write failure is recoverable with the same proposal', () => {
    const { runtime, targetRoot, path, proposal, target, sourceContent, applyOptions } =
      setupDurableSync();
    armSyncTestFault('write-sync-journal', { journalStatus: 'complete' });
    expect(() => applyProjectBackupSync(applyOptions)).toThrow(/finalization/i);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('partially-applied');
    expect(readFileSync(target, 'utf8')).toBe(sourceContent);
    expect(readSyncBase(runtime.stateRoot, targetRoot)?.entries[path]?.sha256).toBe(
      proposal.resources[0]?.sourceDigest,
    );
    expect(readProjectBinding(runtime.stateRoot, targetRoot)).toBeDefined();

    const result = applyProjectBackupSync(applyOptions);
    expect(result.status).toBe('complete');
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('complete');
  });

  test('an unwritable journal still reports applied content and recovers from pending', () => {
    const { runtime, targetRoot, path, proposal, target, sourceContent, applyOptions } =
      setupDurableSync();
    // Let the pre-commit pending write pass, then fail both the post-commit
    // partially-applied write and its best-effort repeat.
    armSyncTestFault('write-sync-journal', { times: 2, skip: 1 });
    expect(() => applyProjectBackupSync(applyOptions)).toThrow(/finalization/i);
    expect(readFileSync(target, 'utf8')).toBe(sourceContent);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('pending');
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toBeUndefined();

    const result = applyProjectBackupSync(applyOptions);
    expect(result.appliedPaths).toEqual([path]);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('complete');
    expect(readSyncBase(runtime.stateRoot, targetRoot)?.entries[path]?.sha256).toBe(
      proposal.resources[0]?.sourceDigest,
    );
  });

  test('init-only sync failure keeps a complete memory root and finalizes on retry', () => {
    const { root, runtime, targetRoot } = syncFixture();
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, [
      { path: 'transfer/active-task.json', content: '{"taskId":"active-task"}' },
    ]);
    const memoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.resources).toEqual([]);
    const applyOptions = {
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    };
    armSyncTestFault('write-sync-base');
    expect(() => applyProjectBackupSync(applyOptions)).toThrow(/finalization/i);
    expect(existsSync(join(memoryRoot, 'core.md'))).toBe(true);
    expect(existsSync(join(memoryRoot, 'README.md'))).toBe(true);
    expect(existsSync(join(memoryRoot, '.gitignore'))).toBe(false);
    expect(existsSync(join(memoryRoot, 'distilled'))).toBe(false);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('partially-applied');
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toBeUndefined();

    const result = applyProjectBackupSync(applyOptions);
    expect(result.status).toBe('complete');
    expect(result.appliedPaths).toEqual([]);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('complete');
    expect(readSyncBase(runtime.stateRoot, targetRoot)?.entries).toEqual({});
  });

  test('recovery fails closed when applied content drifted after a partial apply', () => {
    const { runtime, targetRoot, proposal, target, applyOptions } = setupDurableSync();
    armSyncTestFault('write-sync-base');
    expect(() => applyProjectBackupSync(applyOptions)).toThrow(/finalization/i);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('partially-applied');
    const tampered = `${readFileSync(target, 'utf8')}\n- Tampered after partial apply.\n`;
    writeFileSync(target, tampered);

    expect(() => applyProjectBackupSync(applyOptions)).toThrow(/pre-image|staging|conflict/i);
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toBeUndefined();
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('partially-applied');
    expect(readFileSync(target, 'utf8')).toBe(tampered);
  });

  test('recovery refuses a different bundle presented with the original proposal id', () => {
    const {
      root,
      runtime,
      sourceRoot,
      targetRoot,
      path,
      proposal,
      target,
      targetMemoryRoot,
      sourceContent,
      applyOptions,
    } = setupDurableSync();
    armSyncTestFault('write-sync-base');
    expect(() => applyProjectBackupSync(applyOptions)).toThrow(/finalization/i);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('partially-applied');
    clearSyncTestFaults();

    const otherFinding = seedFinding(runtime, sourceRoot, {
      title: 'Unrelated bundle conclusion',
      conclusion: 'A different conclusion that belongs to another bundle identity.',
    });
    const bundleB = join(root, 'bundle-b');
    writeSyncBundle(bundleB, [
      {
        path: `distilled/${basename(otherFinding.path)}`,
        content: readFileSync(otherFinding.path, 'utf8'),
      },
    ]);
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot: bundleB,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/identity|stale/i);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('partially-applied');
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toBeUndefined();
    expect(readFileSync(target, 'utf8')).toBe(sourceContent);
    expect(existsSync(join(targetMemoryRoot, 'distilled', basename(otherFinding.path)))).toBe(
      false,
    );

    const result = applyProjectBackupSync(applyOptions);
    expect(result.status).toBe('complete');
    expect(result.appliedPaths).toEqual([path]);
    expect(readProjectBinding(runtime.stateRoot, targetRoot)?.projectId).toBe(
      proposal.sourceProjectId,
    );
  });

  test('recovery refuses the same content under a different bundle identity', () => {
    const { root, runtime, targetRoot, path, proposal, target, sourceContent, applyOptions } =
      setupDurableSync();
    armSyncTestFault('write-sync-base');
    expect(() => applyProjectBackupSync(applyOptions)).toThrow(/finalization/i);
    clearSyncTestFaults();

    const bundleB = join(root, 'bundle-b');
    writeSyncBundle(bundleB, [{ path, content: sourceContent }]);
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot: bundleB,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/identity|stale/i);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('partially-applied');
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toBeUndefined();
    expect(readFileSync(target, 'utf8')).toBe(sourceContent);
  });

  test('a conflicted current plan can never bypass recovery of the original proposal', () => {
    const {
      root,
      runtime,
      targetRoot,
      path,
      manifest,
      proposal,
      target,
      sourceContent,
      applyOptions,
    } = setupDurableSync();
    armSyncTestFault('write-sync-base');
    expect(() => applyProjectBackupSync(applyOptions)).toThrow(/finalization/i);
    clearSyncTestFaults();

    const bundleB = join(root, 'bundle-b');
    writeSyncBundle(
      bundleB,
      [{ path, content: evidenceVariant(sourceContent, 'Conflicting bundle B.') }],
      { projectId: manifest.project.projectId },
    );
    const planB = planProjectBackupSync({ runtime, bundleRoot: bundleB, projectRoot: targetRoot });
    expect(planB.conflicts.map((conflict) => conflict.reasonCode)).toEqual(['local-untracked']);
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot: bundleB,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/conflict|local-untracked/i);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('partially-applied');
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toBeUndefined();
    expect(readFileSync(target, 'utf8')).toBe(sourceContent);
  });

  test('post-commit verification failure journals the applied paths for audit', () => {
    const { runtime, path, proposal, target, sourceContent, applyOptions } = setupDurableSync();
    armSyncTestFault('verify-sync-targets');
    expect(() => applyProjectBackupSync(applyOptions)).toThrow(/finalization/i);
    const journal = journalOf(runtime.stateRoot, proposal.proposalId);
    expect(journal.status).toBe('partially-applied');
    expect(journal.appliedPaths).toEqual([path]);
    expect(readFileSync(target, 'utf8')).toBe(sourceContent);
  });

  test('recovery re-validates alias ownership and refuses before binding/base/complete', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding1 = seedFinding(runtime, sourceRoot);
    const finding2 = seedFinding(runtime, sourceRoot, {
      title: 'Second recovery finding',
      conclusion: 'A second conclusion committed before the alias conflict appears.',
    });
    const path1 = `distilled/${basename(finding1.path)}`;
    const path2 = `distilled/${basename(finding2.path)}`;
    const content1 = readFileSync(finding1.path, 'utf8');
    const content2 = readFileSync(finding2.path, 'utf8');
    const alias = 'github.com/recovery/claimed-repo';

    // Bind the target to project P without the alias.
    const bundleA0 = join(root, 'bundle-a0');
    const manifestA0 = writeSyncBundle(bundleA0, [{ path: path1, content: content1 }]);
    const projectId = manifestA0.project.projectId;
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleA0);
    const planA0 = planProjectBackupSync({
      runtime,
      bundleRoot: bundleA0,
      projectRoot: targetRoot,
    });
    expect(planA0.conflicts).toEqual([]);
    applyProjectBackupSync({
      runtime,
      bundleRoot: bundleA0,
      projectRoot: targetRoot,
      proposalId: planA0.proposalId,
    });
    expect(readProjectBinding(runtime.stateRoot, targetRoot)?.projectId).toBe(projectId);

    // A adds path2 plus the alias; a base-write fault leaves it partially-applied.
    const bundleA = join(root, 'bundle-a');
    writeSyncBundle(
      bundleA,
      [
        { path: path1, content: content1 },
        { path: path2, content: content2 },
      ],
      { projectId, remoteAliases: [alias] },
    );
    const planA = planProjectBackupSync({ runtime, bundleRoot: bundleA, projectRoot: targetRoot });
    expect(planA.conflicts).toEqual([]);
    armSyncTestFault('write-sync-base');
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot: bundleA,
        projectRoot: targetRoot,
        proposalId: planA.proposalId,
      }),
    ).toThrow(/finalization/i);
    clearSyncTestFaults();
    expect(journalOf(runtime.stateRoot, planA.proposalId).status).toBe('partially-applied');
    const target2 = join(targetMemoryRoot, path2);
    expect(readFileSync(target2, 'utf8')).toBe(content2);
    const baseBefore = readSyncBase(runtime.stateRoot, targetRoot);
    const preImageManifest = join(
      preImageDir(runtime.stateRoot, planA.proposalId),
      'pre-images.json',
    );
    expect(existsSync(preImageManifest)).toBe(true);

    // Another project Q claims the alias after A committed but before it finished.
    const otherRoot = join(root, 'other-project');
    mkdirSync(otherRoot, { recursive: true });
    const bundleB = join(root, 'bundle-b');
    writeSyncBundle(bundleB, [{ path: path1, content: content1 }], { remoteAliases: [alias] });
    bindSyncTarget(runtime, otherRoot, bundleB);
    const planB = planProjectBackupSync({ runtime, bundleRoot: bundleB, projectRoot: otherRoot });
    expect(planB.conflicts).toEqual([]);
    applyProjectBackupSync({
      runtime,
      bundleRoot: bundleB,
      projectRoot: otherRoot,
      proposalId: planB.proposalId,
    });

    // Recovery of A must refuse on alias ownership before any finalization write.
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot: bundleA,
        projectRoot: targetRoot,
        proposalId: planA.proposalId,
      }),
    ).toThrow(/remote-alias-conflict/);
    expect(readFileSync(target2, 'utf8')).toBe(content2);
    expect(readFileSync(join(targetMemoryRoot, path1), 'utf8')).toBe(content1);
    expect(journalOf(runtime.stateRoot, planA.proposalId).status).toBe('partially-applied');
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toEqual(baseBefore);
    expect(readProjectBinding(runtime.stateRoot, targetRoot)?.projectId).toBe(projectId);
    expect(existsSync(preImageManifest)).toBe(true);
  });

  test('recovery surfaces an unsupported rollback-incomplete journal instead of masking it as stale', () => {
    const { runtime, targetRoot, proposal, applyOptions } = setupDurableSync();
    // Drift the target so the recomputed proposal differs (already-present).
    seedFinding(runtime, targetRoot);
    // Record an unsupported tamper/rollback state for the original proposal.
    const journal = journalOf(runtime.stateRoot, proposal.proposalId);
    writeSyncJournal(runtime.stateRoot, { ...journal, status: 'rollback-incomplete' });
    expect(() => applyProjectBackupSync(applyOptions)).toThrow(/rollback-incomplete|pre-image/i);
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toBeUndefined();
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('rollback-incomplete');
  });
});
