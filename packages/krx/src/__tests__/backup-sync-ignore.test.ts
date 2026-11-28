import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { applyProjectBackupSync, planProjectBackupSync } from '../lib/backup/sync/index.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { readProjectBinding } from '../lib/memory/project/project-registry-files.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { bundleFromDistilled, seedFinding, syncFixture } from './helpers/backup-sync.js';

function boundSyncFixture() {
  const fixture = syncFixture();
  const { root, runtime, sourceRoot, targetRoot } = fixture;
  const finding = seedFinding(runtime, sourceRoot);
  const sourceBinding = readProjectBinding(runtime.stateRoot, sourceRoot);
  if (!sourceBinding) throw new Error('Expected a source binding');
  const bundleRoot = join(root, 'bundle');
  bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), bundleRoot, {
    projectId: sourceBinding.projectId,
  });
  initializeProjectMemory(runtime, targetRoot, { projectId: sourceBinding.projectId });
  const targetMemoryRoot = resolveMemoryRoot(runtime, targetRoot);
  return { ...fixture, finding, bundleRoot, targetMemoryRoot };
}

describe('backup sync initialization boundary', () => {
  test('sync requires an initialized central context and never initializes a bare binding', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), bundleRoot);
    expect(() => planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot })).toThrow(
      /initialized central project Memory context/i,
    );
    expect(readProjectBinding(runtime.stateRoot, targetRoot)).toBeUndefined();
    expect(existsSync(join(targetRoot, '.agent-docs'))).toBe(false);
  });

  test('sync never creates or rewrites ignore files in the central root', () => {
    const { runtime, targetRoot, bundleRoot, targetMemoryRoot, finding } = boundSyncFixture();
    const gitignore = 'node_modules/\n*.log\n';
    const ignore = 'coverage/\n';
    writeFileSync(join(targetMemoryRoot, '.gitignore'), gitignore);
    writeFileSync(join(targetMemoryRoot, '.ignore'), ignore);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([]);
    applyProjectBackupSync({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(readFileSync(join(targetMemoryRoot, '.gitignore'), 'utf8')).toBe(gitignore);
    expect(readFileSync(join(targetMemoryRoot, '.ignore'), 'utf8')).toBe(ignore);
    expect(existsSync(join(targetMemoryRoot, 'distilled', basename(finding.path)))).toBe(true);
    expect(existsSync(join(targetRoot, '.agent-docs'))).toBe(false);
    expect(existsSync(join(targetRoot, '.gitignore'))).toBe(false);
    expect(existsSync(join(targetRoot, '.ignore'))).toBe(false);
  });

  test('plan rejects an occupied target directory with zero side effects', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), bundleRoot);
    const occupied = join(targetRoot, '.agent-docs');
    mkdirSync(occupied, { recursive: true });
    writeFileSync(join(occupied, 'core.md'), '# old content\n');
    expect(() => planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot })).toThrow(
      /conflict/i,
    );
    expect(readFileSync(join(occupied, 'core.md'), 'utf8')).toBe('# old content\n');
    expect(readProjectBinding(runtime.stateRoot, targetRoot)).toBeUndefined();
  });

  test('fresh central initialization creates no ignore files at all', () => {
    const { runtime, targetRoot, bundleRoot, targetMemoryRoot } = boundSyncFixture();
    for (const name of ['.gitignore', '.ignore']) {
      expect(existsSync(join(targetMemoryRoot, name))).toBe(false);
    }
    expect(existsSync(join(targetMemoryRoot, 'core.md'))).toBe(true);
    expect(existsSync(join(targetMemoryRoot, 'README.md'))).toBe(true);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([]);
    applyProjectBackupSync({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    for (const name of ['.gitignore', '.ignore']) {
      expect(existsSync(join(targetMemoryRoot, name))).toBe(false);
    }
  });
});
