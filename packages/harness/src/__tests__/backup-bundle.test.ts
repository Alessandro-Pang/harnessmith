import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { runCli } from '../cli.js';
import { checkpointTask, initTask } from '../commands/task/task.js';
import { backupArchiveYearMonth } from '../lib/backup/bundle/backup-contract.js';
import { exportProjectBackup, inspectProjectBackup } from '../lib/backup/bundle/backup-export.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { readProjectBinding } from '../lib/memory/project/project-binding.js';
import { assertMode, capturedIo, harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-backup-bundle-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'source-project');
  mkdirSync(projectRoot, { recursive: true });
  return { root, runtime, projectRoot };
}

function memoryDocument(title: string, status: 'active' | 'archived' = 'active'): string {
  return `---
title: ${title}
description: ${title} documents a durable restore decision
type: distilled-memory
memory-kind: distilled
status: ${status}
owners: [test-owner]
created: '2026-11-01'
updated: '2026-11-01'
project: source-project
tags: [example]
scope: []
source-refs: []
source-of-truth: false
schema-version: 1
---

# ${title}

A durable decision that must survive restore.
`;
}

function seedProject(projectRoot: string, runtime: ReturnType<typeof harnessRuntime>): void {
  initTask(runtime, {
    project: projectRoot,
    id: 'source-task',
    objective: 'Restore project memory safely',
    acceptance: ['Restore durable memory'],
    nextAction: 'Verify the restored workspace',
  });
  const memoryRoot = resolveMemoryRoot(runtime, projectRoot);
  mkdirSync(join(memoryRoot, 'distilled'), { recursive: true });
  writeFileSync(join(memoryRoot, 'distilled', 'example.md'), memoryDocument('Example finding'));
  mkdirSync(join(memoryRoot, '_archive', '2026', '11', 'distilled'), { recursive: true });
  writeFileSync(
    join(memoryRoot, '_archive', '2026', '11', 'distilled', 'old.md'),
    memoryDocument('Archived finding', 'archived'),
  );
  runCli(
    [
      'memory',
      'capture-input',
      projectRoot,
      '--title',
      'Private project input',
      '--content',
      'This original input is excluded from the default backup profile.',
      '--source',
      'chat',
      '--mode',
      'verbatim',
      '--purpose',
      'explicit-retain',
      '--retention',
      'durable',
      '--json',
    ],
    { runtime, io: capturedIo() },
  );
  checkpointTask(
    {
      project: projectRoot,
      id: 'source-task',
      summary: 'Exported the durable documents',
      nextAction: 'Verify the restored workspace',
    },
    capturedIo(),
    runtime,
  );
  checkpointTask(
    {
      project: projectRoot,
      id: 'source-task',
      summary: 'Kept a checkpoint without a next action',
    },
    capturedIo(),
    runtime,
  );
}

describe('project backup bundle', () => {
  test('derives archive dates and falls back to the current UTC year and month', () => {
    expect(backupArchiveYearMonth('_archive/2020/05/distilled/old.md')).toEqual({
      year: '2020',
      month: '05',
    });
    const now = new Date();
    expect(backupArchiveYearMonth('inputs/plain.md')).toEqual({
      year: String(now.getUTCFullYear()),
      month: String(now.getUTCMonth() + 1).padStart(2, '0'),
    });
  });
  test('exports only selected resources and inspects their digests', () => {
    const { root, runtime, projectRoot } = fixture();
    seedProject(projectRoot, runtime);
    const output = join(root, 'bundle');

    const manifest = exportProjectBackup({ runtime, projectRoot, output });
    const inspected = inspectProjectBackup(output);

    expect(inspected.manifest.bundleDigest).toBe(manifest.bundleDigest);
    expect(manifest.format).toBe('harnessmith-project-backup');
    expect(manifest).not.toHaveProperty('provider');
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.sourceDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(manifest.bundleDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(manifest.project.projectId).toBe(
      readProjectBinding(runtime.stateRoot, projectRoot)?.projectId,
    );
    expect(manifest.contentClasses).toEqual(['durable', 'closed-history', 'transfer-brief']);
    expect(manifest.resources.map((resource) => resource.path).sort()).toEqual([
      '_archive/2026/11/distilled/old.md',
      'distilled/example.md',
      'transfer/source-task.json',
    ]);
    expect(manifest.resources.map((resource) => resource.role).sort()).toEqual([
      'closed-history',
      'durable',
      'transfer-brief',
    ]);
    const serialized = readFileSync(join(output, 'manifest.json'), 'utf8');
    expect(serialized).not.toContain('Private project input');
    expect(serialized).not.toContain(projectRoot);
    expect(serialized).not.toContain('projectRoot');
    expect(serialized).not.toContain('evidence');
    expect(
      readFileSync(join(output, 'resources', 'transfer', 'source-task.json'), 'utf8'),
    ).toContain('source-task');
    assertMode(join(output, 'manifest.json'), 0o600);
  });

  test('requires explicit consent before exporting sensitive history', () => {
    const { root, runtime, projectRoot } = fixture();
    seedProject(projectRoot, runtime);

    expect(() =>
      exportProjectBackup({ runtime, projectRoot, output: join(root, 'full'), profile: 'full' }),
    ).toThrow(/include-sensitive/);

    const manifest = exportProjectBackup({
      runtime,
      projectRoot,
      output: join(root, 'full'),
      profile: 'full',
      includeSensitive: true,
    });
    expect(manifest.contentClasses).toContain('sensitive-history');
    expect(manifest.resources.some((resource) => resource.path.startsWith('inputs/'))).toBe(true);
  });

  test('rejects tampering, unexpected resources, and overwriting an existing bundle', () => {
    const { root, runtime, projectRoot } = fixture();
    seedProject(projectRoot, runtime);
    const output = join(root, 'bundle');
    exportProjectBackup({ runtime, projectRoot, output });

    expect(() => exportProjectBackup({ runtime, projectRoot, output })).toThrow(/already exists/);

    writeFileSync(join(output, 'resources', 'distilled', 'example.md'), 'tampered');
    expect(() => inspectProjectBackup(output)).toThrow(/digest/i);

    writeFileSync(
      join(output, 'resources', 'distilled', 'example.md'),
      memoryDocument('Example finding'),
    );
    writeFileSync(join(output, 'resources', 'unexpected.md'), 'unexpected');
    expect(() => inspectProjectBackup(output)).toThrow(/unexpected/i);
  });

  test('cleans only a newly claimed bundle when publication fails', () => {
    const { root, runtime, projectRoot } = fixture();
    seedProject(projectRoot, runtime);
    const output = join(root, 'bundle');
    expect(() =>
      exportProjectBackup({
        runtime,
        projectRoot,
        output,
        beforePublish: () => {
          throw new Error('injected publication failure');
        },
      }),
    ).toThrow(/injected publication failure/);
    expect(existsSync(output)).toBe(false);
  });

  test('rejects hardlinked resources during inspection', () => {
    const { root, runtime, projectRoot } = fixture();
    seedProject(projectRoot, runtime);
    const output = join(root, 'bundle');
    exportProjectBackup({ runtime, projectRoot, output });
    const shared = join(root, 'shared.md');
    const resource = join(output, 'resources', 'distilled', 'example.md');
    writeFileSync(shared, memoryDocument('Example finding'));
    rmSync(resource);
    linkSync(shared, resource);
    expect(() => inspectProjectBackup(output)).toThrow(/regular file|linked/i);
  });

  test('refuses to export a bundle into the memory root', () => {
    const { runtime, projectRoot, root } = fixture();
    seedProject(projectRoot, runtime);
    expect(() =>
      exportProjectBackup({
        runtime,
        projectRoot,
        output: join(resolveMemoryRoot(runtime, projectRoot), 'bundle'),
      }),
    ).toThrow(/outside.*memory|memory root/i);
    expect(() => inspectProjectBackup(join(root, 'missing'))).toThrow(/manifest/i);
  });
});
