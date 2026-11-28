import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { runCli } from '../cli.js';
import type { SyncProposal } from '../lib/backup/sync/index.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import {
  bindSyncTarget,
  bundleFromDistilled,
  seedFinding,
  syncFixture,
  writeSyncBundle,
} from './helpers/backup-sync.js';
import { capturedIo, elementAt } from './helpers/harness.js';

describe('backup sync CLI', () => {
  test('plans and applies through backup sync with proposal consent', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), bundleRoot);
    bindSyncTarget(runtime, targetRoot, bundleRoot);

    const planIo = capturedIo();
    expect(
      runCli(['backup', 'sync', bundleRoot, '--project', targetRoot, '--json'], {
        runtime,
        io: planIo,
      }),
    ).toBe(0);
    const proposal = JSON.parse(elementAt(planIo.logs, 0)) as SyncProposal;
    expect(proposal.action).toBe('sync');
    expect(proposal.proposalId).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(existsSync(join(targetRoot, '.agent-docs'))).toBe(false);

    const applyIo = capturedIo();
    expect(
      runCli(
        [
          'backup',
          'sync',
          bundleRoot,
          '--project',
          targetRoot,
          '--proposal',
          proposal.proposalId,
          '--yes',
          '--json',
        ],
        { runtime, io: applyIo },
      ),
    ).toBe(0);
    const result = JSON.parse(elementAt(applyIo.logs, 0)) as { appliedPaths: string[] };
    expect(result.appliedPaths).toEqual([`distilled/${basename(finding.path)}`]);
    expect(
      readFileSync(
        join(resolveMemoryRoot(runtime, targetRoot), 'distilled', basename(finding.path)),
        'utf8',
      ),
    ).toBe(readFileSync(finding.path, 'utf8'));
  });

  test('apply requires both --proposal and --yes', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromDistilled(resolveMemoryRoot(runtime, sourceRoot), bundleRoot);
    bindSyncTarget(runtime, targetRoot, bundleRoot);
    expect(() =>
      runCli(['backup', 'sync', bundleRoot, '--project', targetRoot, '--yes'], {
        runtime,
        io: capturedIo(),
      }),
    ).toThrow(/both --proposal <id> and --yes/);
    expect(() =>
      runCli(
        [
          'backup',
          'sync',
          bundleRoot,
          '--project',
          targetRoot,
          '--proposal',
          `sha256:${'f'.repeat(64)}`,
        ],
        { runtime, io: capturedIo() },
      ),
    ).toThrow(/both --proposal <id> and --yes/);
  });

  test('never applies transfer briefs or archived history through sync', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, [
      { path: `distilled/${basename(finding.path)}`, content: readFileSync(finding.path, 'utf8') },
      { path: 'transfer/active-task.json', content: '{"taskId":"active-task"}' },
      { path: '_archive/2026/11/distilled/old.md', content: 'closed history' },
    ]);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
    const planIo = capturedIo();
    runCli(['backup', 'sync', bundleRoot, '--project', targetRoot, '--json'], {
      runtime,
      io: planIo,
    });
    const proposal = JSON.parse(elementAt(planIo.logs, 0)) as SyncProposal;
    runCli(
      [
        'backup',
        'sync',
        bundleRoot,
        '--project',
        targetRoot,
        '--proposal',
        proposal.proposalId,
        '--yes',
        '--json',
      ],
      { runtime, io: capturedIo() },
    );
    expect(existsSync(join(targetMemoryRoot, 'working'))).toBe(false);
    expect(existsSync(join(targetMemoryRoot, '_archive'))).toBe(false);
    expect(existsSync(join(targetMemoryRoot, 'transfer'))).toBe(false);
  });

  test('conflicted plans report conflicts and refuse apply', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, [
      { path: `distilled/${basename(finding.path)}`, content: readFileSync(finding.path, 'utf8') },
      { path: 'distilled/untyped.md', content: '---\ntitle: Untyped\n---\n\nplain text\n' },
    ]);
    bindSyncTarget(runtime, targetRoot, bundleRoot);
    const planIo = capturedIo();
    runCli(['backup', 'sync', bundleRoot, '--project', targetRoot, '--json'], {
      runtime,
      io: planIo,
    });
    const proposal = JSON.parse(elementAt(planIo.logs, 0)) as SyncProposal;
    expect(proposal.conflicts.length).toBeGreaterThan(0);
    expect(() =>
      runCli(
        [
          'backup',
          'sync',
          bundleRoot,
          '--project',
          targetRoot,
          '--proposal',
          proposal.proposalId,
          '--yes',
        ],
        { runtime, io: capturedIo() },
      ),
    ).toThrow(/conflict/i);
  });
});
