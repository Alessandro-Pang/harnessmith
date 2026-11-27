import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  applyProjectBackupSync,
  planProjectBackupSync,
  readSyncBase,
  readSyncJournal,
  type SyncJournal,
} from '../lib/backup/sync.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { bundleFromDistilled, seedFinding, syncFixture } from './helpers/backup-sync.js';

function journalOf(stateRoot: string, proposalId: string): SyncJournal {
  const journal = readSyncJournal(stateRoot, proposalId);
  if (!journal) throw new Error('Expected a sync journal');
  return journal;
}

describe('backup sync ignore and initialization boundary', () => {
  test('plan flags existing legacy ignore rules that initialization would rewrite', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(join(sourceRoot, '.agent-docs'), bundleRoot);
    const memoryRoot = join(targetRoot, '.agent-docs');
    mkdirSync(memoryRoot, { recursive: true });
    const gitignore = 'node_modules/\n*.log\n';
    const ignore = 'coverage/\n';
    writeFileSync(join(memoryRoot, '.gitignore'), gitignore);
    writeFileSync(join(memoryRoot, '.ignore'), ignore);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([
      { path: join(memoryRoot, '.gitignore'), reasonCode: 'legacy-ignore-conflict' },
      { path: join(memoryRoot, '.ignore'), reasonCode: 'legacy-ignore-conflict' },
    ]);
    expect(readFileSync(join(memoryRoot, '.gitignore'), 'utf8')).toBe(gitignore);
    expect(readFileSync(join(memoryRoot, '.ignore'), 'utf8')).toBe(ignore);
  });

  test('apply never silently rewrites existing legacy ignore rules', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(join(sourceRoot, '.agent-docs'), bundleRoot);
    const memoryRoot = join(targetRoot, '.agent-docs');
    mkdirSync(memoryRoot, { recursive: true });
    const gitignore = 'node_modules/\n*.log\n';
    writeFileSync(join(memoryRoot, '.gitignore'), gitignore);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/ignore|non-allowlist/i);
    expect(readFileSync(join(memoryRoot, '.gitignore'), 'utf8')).toBe(gitignore);
    expect(existsSync(join(memoryRoot, 'distilled', basename(finding.path)))).toBe(false);
    expect(existsSync(join(memoryRoot, 'core.md'))).toBe(false);
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toBeUndefined();
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('conflict');
  });

  test('apply rejects ignore drift introduced after planning before any write', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    initializeProjectMemory(runtime, targetRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(join(sourceRoot, '.agent-docs'), bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([]);
    const memoryRoot = join(targetRoot, '.agent-docs');
    const drifted = 'node_modules/\n*.log\n';
    writeFileSync(join(memoryRoot, '.gitignore'), drifted);
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/ignore|non-allowlist/i);
    expect(readFileSync(join(memoryRoot, '.gitignore'), 'utf8')).toBe(drifted);
    expect(existsSync(join(memoryRoot, 'distilled', basename(finding.path)))).toBe(false);
    expect(journalOf(runtime.stateRoot, proposal.proposalId).status).toBe('validation-failed');
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toBeUndefined();
  });

  test('root initialization still creates canonical ignore rules for new memory roots', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(join(sourceRoot, '.agent-docs'), bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([]);
    applyProjectBackupSync({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    const memoryRoot = join(targetRoot, '.agent-docs');
    for (const name of ['.gitignore', '.ignore']) {
      expect(readFileSync(join(memoryRoot, name), 'utf8').split(/\r?\n/)).toContain('*');
    }
    expect(existsSync(join(memoryRoot, 'core.md'))).toBe(true);
    expect(existsSync(join(memoryRoot, 'README.md'))).toBe(true);
    expect(existsSync(join(memoryRoot, 'distilled', basename(finding.path)))).toBe(true);
  });

  test('initialized roots with canonical ignore rules sync without touching them', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    seedFinding(runtime, sourceRoot);
    initializeProjectMemory(runtime, targetRoot);
    const memoryRoot = join(targetRoot, '.agent-docs');
    const gitignore = readFileSync(join(memoryRoot, '.gitignore'), 'utf8');
    const ignore = readFileSync(join(memoryRoot, '.ignore'), 'utf8');
    const core = readFileSync(join(memoryRoot, 'core.md'), 'utf8');
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(join(sourceRoot, '.agent-docs'), bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([]);
    applyProjectBackupSync({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(readFileSync(join(memoryRoot, '.gitignore'), 'utf8')).toBe(gitignore);
    expect(readFileSync(join(memoryRoot, '.ignore'), 'utf8')).toBe(ignore);
    expect(readFileSync(join(memoryRoot, 'core.md'), 'utf8')).toBe(core);
  });
});
