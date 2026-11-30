import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  bindSyncTarget,
  bundleFromStorage,
  seedStorageFinding,
  syncFixture,
} from '../../../__tests__/helpers/backup-sync.js';
import { capturedIo, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { globalStorageFixture } from '../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../cli.js';
import { writeGlobalShared } from '../../../lib/memory/shared/global-shared-writer.js';
import type { Runtime } from '../../../types.js';

function cli(runtime: Runtime, args: string[]) {
  const io = capturedIo();
  const exitCode = runCli(args, { runtime, io });
  return { exitCode, io, json: io.logs.length ? JSON.parse(io.logs.join('\n')) : null };
}

describe('backup CLI schema 2 surface', () => {
  test('export and inspect produce schema 2 JSON', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    const exported = cli(runtime, [
      'backup',
      'export',
      sourceRoot,
      '--output',
      bundleRoot,
      '--json',
    ]);
    expect(exported.exitCode).toBe(0);
    expect(exported.json.schemaVersion).toBe(2);
    const inspected = cli(runtime, ['backup', 'inspect', bundleRoot, '--json']);
    expect(inspected.exitCode).toBe(0);
    expect(inspected.json.bundleDigest).toBe(exported.json.bundleDigest);
  });

  test('sync requires proposal and yes together', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
    const plan = cli(targetRuntime, [
      'backup',
      'sync',
      bundleRoot,
      '--project',
      targetRoot,
      '--json',
    ]);
    expect(plan.exitCode).toBe(0);
    const proposalId = plan.json.proposalId;
    expect(() =>
      cli(targetRuntime, [
        'backup',
        'sync',
        bundleRoot,
        '--project',
        targetRoot,
        '--proposal',
        proposalId,
        '--json',
      ]),
    ).toThrow(/--proposal <id> and --yes/);
    const applied = cli(targetRuntime, [
      'backup',
      'sync',
      bundleRoot,
      '--project',
      targetRoot,
      '--proposal',
      proposalId,
      '--yes',
      '--json',
    ]);
    expect(applied.exitCode).toBe(0);
    expect(applied.json.status).toBe('complete');
  });

  test('export-global and sync-global carry shared findings with profile opt-in', () => {
    const { runtime, root } = globalStorageFixture();
    writeGlobalShared(
      runtime,
      {
        kind: 'finding',
        title: 'CLI shared',
        conclusion: 'CLI global sync works.',
        rationale: 'Because.',
        application: 'Use it.',
        evidence: ['CLI suite.'],
        sourceRefs: ['docs/design/final.md'],
        sourceProject: 'prj_source',
      },
      { log() {}, error() {} },
    );
    const bundleRoot = join(root, 'global-bundle');
    const exported = cli(runtime, [
      'backup',
      'export-global',
      '--output',
      bundleRoot,
      '--include-profile',
      '--json',
    ]);
    expect(exported.exitCode).toBe(0);
    expect(exported.json.scope).toBe('global');
    const other = harnessRuntime(join(root, 'device-b'));
    const plan = cli(other, ['backup', 'sync-global', bundleRoot, '--json']);
    expect(plan.exitCode).toBe(0);
    const applied = cli(other, [
      'backup',
      'sync-global',
      bundleRoot,
      '--proposal',
      plan.json.proposalId,
      '--yes',
      '--json',
    ]);
    expect(applied.exitCode).toBe(0);
    expect(applied.json.status).toBe('complete');
  });

  test('forget plan and apply are exposed with explicit confirmation', () => {
    const { runtime, sourceRoot } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const plan = cli(runtime, [
      'backup',
      'forget',
      'plan',
      '--project',
      sourceRoot,
      '--memory-id',
      seeded.memoryId,
      '--json',
    ]);
    expect(plan.exitCode).toBe(0);
    expect(plan.json.targets[0].found).toBe(true);
    expect(() =>
      cli(runtime, [
        'backup',
        'forget',
        'apply',
        '--project',
        sourceRoot,
        '--memory-id',
        seeded.memoryId,
        '--proposal',
        plan.json.proposalId,
        '--json',
      ]),
    ).toThrow();
    const applied = cli(runtime, [
      'backup',
      'forget',
      'apply',
      '--project',
      sourceRoot,
      '--memory-id',
      seeded.memoryId,
      '--proposal',
      plan.json.proposalId,
      '--yes',
      '--json',
    ]);
    expect(applied.exitCode).toBe(0);
    expect(applied.json.status).toBe('complete');
  });
});
