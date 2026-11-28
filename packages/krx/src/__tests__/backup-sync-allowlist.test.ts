import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  applyProjectBackupSync,
  planProjectBackupSync,
  type SyncProposal,
} from '../lib/backup/sync/index.js';
import { updateFrontmatter } from '../lib/contract/frontmatter.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { findingDigest } from '../lib/memory/finding/memory-finding.js';
import {
  bindSyncTarget,
  bundleFromDistilled,
  evidenceVariant,
  initSyncTarget,
  readJson,
  seedExperience,
  seedFinding,
  syncFixture,
  writeSyncBundle,
} from './helpers/backup-sync.js';

function conflictCodes(proposal: SyncProposal): string[] {
  return proposal.conflicts.map((conflict) => conflict.reasonCode).sort();
}

describe('backup sync durable allowlist', () => {
  test('accepts typed findings and experiences and excludes every other role', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const experience = seedExperience(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    const distilled = join(resolveMemoryRoot(runtime, sourceRoot), 'distilled');
    writeSyncBundle(bundleRoot, [
      {
        path: `distilled/${finding.path.split('/').pop()}`,
        content: readFileSync(finding.path, 'utf8'),
      },
      {
        path: `distilled/${experience.path.split('/').pop()}`,
        content: readFileSync(experience.path, 'utf8'),
      },
      { path: 'transfer/active-task.json', content: '{"taskId":"active-task"}' },
      { path: '_archive/2026/11/distilled/old.md', content: 'archived history' },
      { path: 'inputs/private.md', content: 'original input history' },
    ]);
    expect(existsSync(distilled)).toBe(true);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);

    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([]);
    expect(proposal.resources).toHaveLength(2);
    expect(proposal.excludedResources).toBe(3);
    expect(proposal.resources.map((resource) => resource.action)).toEqual(['create', 'create']);
    expect(proposal.resources.map((resource) => resource.identity?.kind).sort()).toEqual([
      'experience',
      'finding',
    ]);

    const result = applyProjectBackupSync({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(result.appliedPaths).toHaveLength(2);
    expect(readFileSync(join(targetMemoryRoot, 'distilled', basename(finding.path)), 'utf8')).toBe(
      readFileSync(finding.path, 'utf8'),
    );
    expect(existsSync(join(targetMemoryRoot, 'transfer'))).toBe(false);
    expect(existsSync(join(targetMemoryRoot, '_archive'))).toBe(false);
    expect(existsSync(join(targetMemoryRoot, 'inputs'))).toBe(false);
    expect(existsSync(join(targetMemoryRoot, 'working'))).toBe(false);
  });

  test('rejects untyped hand-written distilled documents fail-closed', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const untyped = updateFrontmatter(readFileSync(finding.path, 'utf8'), {
      type: 'distilled-memory',
    });
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, [{ path: 'distilled/untyped.md', content: untyped }]);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(conflictCodes(proposal)).toEqual(['invalid-durable-document']);
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/conflict/i);
    expect(existsSync(join(targetMemoryRoot, 'distilled', 'untyped.md'))).toBe(false);
  });

  test('rejects a finding whose finding-digest does not match its conclusion', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const targetProjectId = initSyncTarget(runtime, targetRoot);
    const original = readFileSync(finding.path, 'utf8');
    const tamperedDigest = original.replace(
      /finding-digest: sha256:[a-f0-9]{64}/,
      `finding-digest: sha256:${'b'.repeat(64)}`,
    );
    const tamperedConclusion = original.replace(
      'Only typed durable memory may cross device boundaries.',
      'A conclusion that no longer matches the stored digest.',
    );
    for (const [index, content] of [tamperedDigest, tamperedConclusion].entries()) {
      const bundleRoot = join(root, `bundle-${index}`);
      writeSyncBundle(bundleRoot, [{ path: 'distilled/tampered.md', content }], {
        projectId: targetProjectId,
      });
      const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
      expect(conflictCodes(proposal)).toEqual(['invalid-durable-document']);
    }
  });

  test('rejects an experience with a tampered or missing experience-digest', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const experience = seedExperience(runtime, sourceRoot);
    const targetProjectId = initSyncTarget(runtime, targetRoot);
    const original = readFileSync(experience.path, 'utf8');
    const tampered = original.replace(
      /experience-digest: sha256:[a-f0-9]{64}/,
      `experience-digest: sha256:${'c'.repeat(64)}`,
    );
    const missing = original.replace(/experience-digest: sha256:[a-f0-9]{64}\n/, '');
    for (const [index, content] of [tampered, missing].entries()) {
      const bundleRoot = join(root, `bundle-${index}`);
      writeSyncBundle(bundleRoot, [{ path: 'distilled/experience.md', content }], {
        projectId: targetProjectId,
      });
      const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
      expect(conflictCodes(proposal)).toEqual(['invalid-durable-document']);
    }
  });

  test('rejects current-state, recovery-state, workstream, and expired durable findings', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const targetProjectId = initSyncTarget(runtime, targetRoot);
    const original = readFileSync(finding.path, 'utf8');
    const variants = [
      updateFrontmatter(original, { 'fact-class': 'current-state' }),
      updateFrontmatter(original, { 'fact-class': 'recovery-state' }),
      updateFrontmatter(original, { retention: 'workstream', workstream: 'phase-4' }),
      updateFrontmatter(original, { expires: '2026-12-01' }),
    ];
    for (const [index, content] of variants.entries()) {
      const bundleRoot = join(root, `bundle-${index}`);
      writeSyncBundle(bundleRoot, [{ path: 'distilled/variant.md', content }], {
        projectId: targetProjectId,
      });
      const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
      expect(conflictCodes(proposal)).toEqual(['invalid-durable-document']);
    }
  });

  test('rejects superseded documents without a canonical superseded-by reference', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const superseded = updateFrontmatter(readFileSync(finding.path, 'utf8'), {
      status: 'superseded',
    });
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, [{ path: 'distilled/superseded.md', content: superseded }]);
    bindSyncTarget(runtime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(conflictCodes(proposal)).toEqual(['invalid-durable-document']);
  });

  test('accepts superseded documents whose superseded-by target syncs in the same bundle', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const active = seedFinding(runtime, sourceRoot);
    const older = seedFinding(runtime, sourceRoot, {
      title: 'Older routing conclusion',
      conclusion: 'An earlier conclusion that has since been superseded.',
    });
    const superseded = updateFrontmatter(readFileSync(older.path, 'utf8'), {
      status: 'superseded',
      'superseded-by': active.reference,
    });
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, [
      {
        path: `distilled/${active.path.split('/').pop()}`,
        content: readFileSync(active.path, 'utf8'),
      },
      { path: `distilled/${older.path.split('/').pop()}`, content: superseded },
    ]);
    bindSyncTarget(runtime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([]);
    const result = applyProjectBackupSync({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(result.appliedPaths).toHaveLength(2);
  });

  test('fails closed when a durable resource contains high-confidence secret material', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const secret = `ghp_${'A'.repeat(24)}`;
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, [
      {
        path: 'distilled/secret.md',
        content: evidenceVariant(readFileSync(finding.path, 'utf8'), secret),
      },
    ]);
    bindSyncTarget(runtime, targetRoot, bundleRoot);
    expect(() => planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot })).toThrow(
      /secret/i,
    );
  });

  test('rejects invalid UTF-8 local documents instead of matching replacement digests', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const path = `distilled/${basename(finding.path)}`;
    const remoteContent = evidenceVariant(
      readFileSync(finding.path, 'utf8'),
      'Unicode replacement \uFFFD marker',
    );
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, [{ path, content: remoteContent }]);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
    // The local document is byte-identical except the U+FFFD is a raw 0xFF,
    // which is invalid UTF-8 and must never digest as the replacement text.
    const target = join(targetMemoryRoot, path);
    mkdirSync(dirname(target), { recursive: true });
    const [head = '', tail = ''] = remoteContent.split('\uFFFD');
    writeFileSync(
      target,
      Buffer.concat([Buffer.from(head, 'utf8'), Buffer.from([0xff]), Buffer.from(tail, 'utf8')]),
    );
    expect(() => planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot })).toThrow(
      /utf-8/i,
    );
    expect(readFileSync(target)).toEqual(
      Buffer.concat([Buffer.from(head, 'utf8'), Buffer.from([0xff]), Buffer.from(tail, 'utf8')]),
    );
  });

  test('blocks the whole project when the durable byte budget is exceeded', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const original = readFileSync(finding.path, 'utf8');
    const padding = `- ${'x'.repeat(480)}\n`.repeat(3900);
    const resources = Array.from({ length: 9 }, (_, index) => {
      const conclusion = `Budget conclusion ${index} stays distinct for the byte budget regression.`;
      const content = updateFrontmatter(original, {
        title: `Budget finding ${index}`,
        'document-purpose': `Budget finding ${index}`,
        description: `Budget finding ${index} documents durable sync budget limits`,
        'finding-digest': `sha256:${findingDigest('analysis', conclusion)}`,
      }).replace('Only typed durable memory may cross device boundaries.', conclusion);
      return {
        path: `distilled/budget-${index}.md`,
        content: evidenceVariant(content, `budget padding ${index}`).replace(
          '# 证据\n\n',
          `# 证据\n\n${padding}`,
        ),
      };
    });
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, resources);
    bindSyncTarget(runtime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(conflictCodes(proposal)).toContain('sync-budget-exceeded');
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/conflict/i);
  });

  test('rejects an oversized proposal for legal resources before anything is staged', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const original = readFileSync(finding.path, 'utf8');
    const resources = Array.from({ length: 2600 }, (_, index) => {
      const conclusion = `Proposal budget conclusion ${index} stays distinct for the size guard.`;
      const content = updateFrontmatter(original, {
        title: `Proposal budget finding ${index}`,
        'document-purpose': `Proposal budget finding ${index}`,
        description: `Proposal budget finding ${index} documents the staging size guard`,
        'finding-digest': `sha256:${findingDigest('analysis', conclusion)}`,
      }).replace('Only typed durable memory may cross device boundaries.', conclusion);
      return { path: `distilled/proposal-budget-${index}.md`, content };
    });
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, resources);
    bindSyncTarget(runtime, targetRoot, bundleRoot);
    expect(() => planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot })).toThrow(
      /budget/i,
    );
    expect(existsSync(join(runtime.stateRoot, 'project-backup', 'sync', 'staging'))).toBe(false);
    expect(existsSync(join(targetRoot, '.agent-docs'))).toBe(false);
  });

  test('rejects more durable resources than the proposal schema budget allows', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const original = readFileSync(finding.path, 'utf8');
    const resources = Array.from({ length: 600 }, (_, index) => {
      const conclusion = `Resource count conclusion ${index} stays distinct for the count guard.`;
      const content = updateFrontmatter(original, {
        title: `Count budget finding ${index}`,
        'document-purpose': `Count budget finding ${index}`,
        description: `Count budget finding ${index} documents the resource count guard`,
        'finding-digest': `sha256:${findingDigest('analysis', conclusion)}`,
      }).replace('Only typed durable memory may cross device boundaries.', conclusion);
      return { path: `distilled/count-budget-${index}.md`, content };
    });
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, resources);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(conflictCodes(proposal)).toContain('sync-budget-exceeded');
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/conflict/i);
    expect(existsSync(join(targetMemoryRoot, 'distilled'))).toBe(false);
  });

  test('plans are read-only for memory and bindings and persist staging plus journal', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), bundleRoot);
    bindSyncTarget(runtime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(existsSync(join(targetRoot, '.agent-docs'))).toBe(false);
    const stagingProposal = join(
      runtime.stateRoot,
      'project-backup',
      'sync',
      'staging',
      proposal.proposalId.replace('sha256:', ''),
      'proposal.json',
    );
    expect(readJson<SyncProposal>(stagingProposal).proposalId).toBe(proposal.proposalId);
    const journalPath = join(
      runtime.stateRoot,
      'project-backup',
      'sync',
      'journal',
      `${proposal.proposalId.replace('sha256:', '')}.json`,
    );
    expect(readJson<{ status: string }>(journalPath).status).toBe('pending');
    expect(proposal.provider).toBe('local-bundle');
    expect(proposal.remoteRevision).toBe(proposal.bundleDigest);
    expect(finding.path).toContain('distilled');
  });
});
