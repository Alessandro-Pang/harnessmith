import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
import {
  applyProjectBackupSync,
  planProjectBackupSync,
  readSyncBase,
  readSyncJournal,
  type SyncJournal,
  type SyncJournalStatus,
  syncBasePath,
  writeSyncJournal,
} from '../lib/backup/sync.js';
import { updateFrontmatter } from '../lib/documentation/frontmatter.js';
import {
  bundleFromDistilled,
  evidenceVariant,
  readJson,
  seedFinding,
  syncFixture,
  writeSyncBundle,
} from './helpers/backup-sync.js';
import { centralProjectFixture } from './helpers/central-project-memory.js';
import { capturedIo } from './helpers/harness.js';

function stagingDir(stateRoot: string, proposalId: string): string {
  return join(stateRoot, 'project-backup', 'sync', 'staging', proposalId.replace('sha256:', ''));
}

function journalOf(stateRoot: string, proposalId: string): SyncJournal {
  const journal = readSyncJournal(stateRoot, proposalId);
  if (!journal) throw new Error('Expected a sync journal');
  return journal;
}

describe('backup sync apply', () => {
  test('applies allowlist entries once, keeps core and non-allowlist files untouched', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const path = `distilled/${basename(finding.path)}`;
    initTask(runtime, {
      project: targetRoot,
      id: 'local-task',
      objective: 'Local work stays untouched by sync',
      acceptance: ['Sync never touches tasks'],
      nextAction: 'Keep working',
    });
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(join(sourceRoot, '.agent-docs'), bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    const corePath = join(targetRoot, '.agent-docs', 'core.md');
    const coreBefore = readFileSync(corePath, 'utf8');
    const taskPath = join(targetRoot, '.agent-docs', 'working', 'local-task', 'task.json');
    const taskBefore = readFileSync(taskPath, 'utf8');

    const result = applyProjectBackupSync({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(result.appliedPaths).toEqual([path]);
    expect(readFileSync(join(targetRoot, '.agent-docs', path), 'utf8')).toBe(
      readFileSync(finding.path, 'utf8'),
    );
    expect(readFileSync(corePath, 'utf8')).toBe(coreBefore);
    expect(readFileSync(corePath, 'utf8')).not.toContain(`memory:${path.replace(/\.md$/, '')}`);
    expect(readFileSync(taskPath, 'utf8')).toBe(taskBefore);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('complete');
    expect(readSyncBase(runtime.stateRoot, targetRoot)?.entries[path]?.sha256).toBe(
      proposal.resources[0]?.sourceDigest,
    );
  });

  test('saves exact pre-images for updated and created targets', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const path = `distilled/${basename(finding.path)}`;
    const firstBundle = join(root, 'bundle-v1');
    const firstManifest = bundleFromDistilled(join(sourceRoot, '.agent-docs'), firstBundle);
    const first = planProjectBackupSync({
      runtime,
      bundleRoot: firstBundle,
      projectRoot: targetRoot,
    });
    applyProjectBackupSync({
      runtime,
      bundleRoot: firstBundle,
      projectRoot: targetRoot,
      proposalId: first.proposalId,
    });
    const original = readFileSync(join(targetRoot, '.agent-docs', path), 'utf8');
    seedFinding(runtime, sourceRoot, { evidence: ['Fast-forward evidence.'] });
    const secondBundle = join(root, 'bundle-v2');
    bundleFromDistilled(join(sourceRoot, '.agent-docs'), secondBundle, {
      projectId: firstManifest.project.projectId,
    });
    const second = planProjectBackupSync({
      runtime,
      bundleRoot: secondBundle,
      projectRoot: targetRoot,
    });
    applyProjectBackupSync({
      runtime,
      bundleRoot: secondBundle,
      projectRoot: targetRoot,
      proposalId: second.proposalId,
    });

    const preImageRoot = join(
      runtime.stateRoot,
      'project-backup',
      'sync',
      'pre-images',
      second.proposalId.replace('sha256:', ''),
    );
    expect(readFileSync(join(preImageRoot, 'files', path), 'utf8')).toBe(original);
    const manifest = readJson<Array<{ path: string; exists: boolean; sha256: string | null }>>(
      join(preImageRoot, 'pre-images.json'),
    );
    expect(manifest).toEqual([expect.objectContaining({ path, exists: true })]);
    const firstPreImages = readJson<Array<{ path: string; exists: boolean }>>(
      join(
        runtime.stateRoot,
        'project-backup',
        'sync',
        'pre-images',
        first.proposalId.replace('sha256:', ''),
        'pre-images.json',
      ),
    );
    expect(firstPreImages).toEqual([expect.objectContaining({ path, exists: false })]);
  });

  test('idempotent replay of a completed proposal does not write again', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(join(sourceRoot, '.agent-docs'), bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    const options = {
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    };
    applyProjectBackupSync(options);
    const target = join(targetRoot, '.agent-docs', proposal.resources[0]?.path as string);
    const before = readFileSync(target, 'utf8');
    const replay = applyProjectBackupSync(options);
    expect(replay.appliedPaths).toEqual([]);
    expect(replay.alreadyPresentPaths).toHaveLength(1);
    expect(readFileSync(target, 'utf8')).toBe(before);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('complete');
  });

  test('rejects stale proposals when the target drifted after planning', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(join(sourceRoot, '.agent-docs'), bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    seedFinding(runtime, targetRoot);
    const local = join(targetRoot, '.agent-docs', `distilled/${basename(finding.path)}`);
    const before = readFileSync(local, 'utf8');
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/stale/);
    expect(readFileSync(local, 'utf8')).toBe(before);
  });

  test('fails closed when staging content is tampered after planning', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(join(sourceRoot, '.agent-docs'), bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    const staged = join(
      stagingDir(runtime.stateRoot, proposal.proposalId),
      'resources',
      proposal.resources[0]?.path as string,
    );
    writeFileSync(staged, evidenceVariant(readFileSync(staged, 'utf8'), 'Tampered staging.'));
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/staging|digest/i);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('validation-failed');
    expect(existsSync(join(targetRoot, '.agent-docs', 'distilled'))).toBe(false);
  });

  test('fails closed when the staged proposal identity is tampered', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(join(sourceRoot, '.agent-docs'), bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    const stagedProposalPath = join(
      stagingDir(runtime.stateRoot, proposal.proposalId),
      'proposal.json',
    );
    const stagedProposal = readJson<{ stagingDigest: string }>(stagedProposalPath);
    stagedProposal.stagingDigest = `sha256:${'d'.repeat(64)}`;
    writeFileSync(stagedProposalPath, JSON.stringify(stagedProposal));
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/staging|digest/i);
  });

  test('requires materialized staging before apply', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(join(sourceRoot, '.agent-docs'), bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    rmSync(stagingDir(runtime.stateRoot, proposal.proposalId), { recursive: true, force: true });
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/staging/i);
  });

  test('rolls back and journals validation-failed when root validation rejects the write', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const broken = updateFrontmatter(readFileSync(finding.path, 'utf8'), {
      status: 'superseded',
      'superseded-by': 'memory:distilled/does-not-exist',
    });
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, [{ path: 'distilled/broken-reference.md', content: broken }]);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([]);
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow();
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('validation-failed');
    expect(existsSync(join(targetRoot, '.agent-docs', 'distilled', 'broken-reference.md'))).toBe(
      false,
    );
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toBeUndefined();
  });

  test('one conflict blocks every resource of the project', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, [
      { path: `distilled/${basename(finding.path)}`, content: readFileSync(finding.path, 'utf8') },
      {
        path: 'distilled/untyped.md',
        content: '---\ntitle: Untyped\n---\n\nno frontmatter contract\n',
      },
    ]);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts.length).toBeGreaterThan(0);
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/conflict/i);
    expect(existsSync(join(targetRoot, '.agent-docs', 'distilled', basename(finding.path)))).toBe(
      false,
    );
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('conflict');
  });

  test('projects are isolated: a conflicted project never blocks another project', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(join(sourceRoot, '.agent-docs'), bundleRoot);
    const blockedRoot = join(root, 'blocked-project');
    mkdirSync(blockedRoot, { recursive: true });
    const blockedTarget = join(blockedRoot, '.agent-docs', `distilled/${basename(finding.path)}`);
    mkdirSync(join(blockedRoot, '.agent-docs', 'distilled'), { recursive: true });
    writeFileSync(blockedTarget, evidenceVariant(readFileSync(finding.path, 'utf8'), 'Untracked.'));
    const blocked = planProjectBackupSync({ runtime, bundleRoot, projectRoot: blockedRoot });
    expect(blocked.conflicts.map((conflict) => conflict.reasonCode)).toEqual(['local-untracked']);

    const clean = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(clean.conflicts).toEqual([]);
    const result = applyProjectBackupSync({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: clean.proposalId,
    });
    expect(result.appliedPaths).toHaveLength(1);
    expect(syncBasePath(runtime.stateRoot, targetRoot)).not.toBe(
      syncBasePath(runtime.stateRoot, blockedRoot),
    );
    expect(readSyncBase(runtime.stateRoot, blockedRoot)).toBeUndefined();
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toBeDefined();
  });

  test('syncs into a central store target without touching the legacy checkout memory', () => {
    const fixture = centralProjectFixture();
    const { root, runtime, sourceRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(
      bundleRoot,
      [
        {
          path: `distilled/${basename(finding.path)}`,
          content: readFileSync(finding.path, 'utf8'),
        },
      ],
      { projectId: fixture.binding.projectId },
    );
    const proposal = planProjectBackupSync({
      runtime: fixture.centralRuntime,
      bundleRoot,
      projectRoot: fixture.projectRoot,
    });
    expect(proposal.conflicts).toEqual([]);
    expect(proposal.rootKind).toBe('central-project');
    expect(proposal.targetMemoryRoot).toBe(fixture.memoryRoot);
    expect(proposal.storeId).toBe(fixture.binding.storeId);
    const legacyCore = join(fixture.projectRoot, '.agent-docs', 'core.md');
    const coreBefore = readFileSync(legacyCore, 'utf8');
    const result = applyProjectBackupSync({
      runtime: fixture.centralRuntime,
      bundleRoot,
      projectRoot: fixture.projectRoot,
      proposalId: proposal.proposalId,
    });
    expect(result.appliedPaths).toHaveLength(1);
    expect(existsSync(join(fixture.memoryRoot, `distilled/${basename(finding.path)}`))).toBe(true);
    expect(existsSync(join(fixture.projectRoot, '.agent-docs', 'distilled'))).toBe(false);
    expect(readFileSync(legacyCore, 'utf8')).toBe(coreBefore);
  });

  test('journal contract round-trips every lifecycle status', () => {
    const { runtime } = syncFixture();
    const statuses: SyncJournalStatus[] = [
      'pending',
      'conflict',
      'validation-failed',
      'partially-applied',
      'rollback-incomplete',
      'complete',
    ];
    const proposalId = `sha256:${'e'.repeat(64)}`;
    for (const status of statuses) {
      const journal: SyncJournal = {
        schemaVersion: 1,
        proposalId,
        bundleId: 'backup_journal-test',
        bundleDigest: `sha256:${'a'.repeat(64)}`,
        sourceDigest: `sha256:${'b'.repeat(64)}`,
        sourceProjectId: `prj_${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}`,
        targetProjectRoot: '/tmp/journal-test',
        targetMemoryRoot: '/tmp/journal-test/.agent-docs',
        stagingDigest: `sha256:${'c'.repeat(64)}`,
        expiresOn: '2026-11-22',
        status,
        updatedAt: new Date().toISOString(),
        appliedPaths: [],
        conflicts: [],
      };
      writeSyncJournal(runtime.stateRoot, journal);
      expect(readSyncJournal(runtime.stateRoot, proposalId)?.status).toBe(status);
    }
    expect(() => readSyncJournal(runtime.stateRoot, 'not-a-digest')).toThrow(/proposal/i);
  });

  test('apply uses the captured io for validated writes', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(join(sourceRoot, '.agent-docs'), bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    const io = capturedIo();
    applyProjectBackupSync({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
      io,
    });
    expect(io.errors).toEqual([]);
  });
});
