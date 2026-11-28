import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
import {
  backupBundleDigest,
  backupSourceDigest,
  type ProjectBackupManifest,
} from '../lib/backup/bundle/backup-contract.js';
import { exportProjectBackup, inspectProjectBackup } from '../lib/backup/bundle/backup-export.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-backup-export-validation-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'source-project');
  mkdirSync(projectRoot, { recursive: true });
  return { root, runtime, projectRoot };
}

function memoryDocument(title: string): string {
  return `---
title: ${title}
description: ${title} documents a durable export decision
type: distilled-memory
memory-kind: distilled
status: active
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

A durable decision that must survive export.
`;
}

test('an empty export still creates resources and passes full inspection', () => {
  const { root, runtime, projectRoot } = fixture();
  initializeProjectMemory(runtime, projectRoot);
  const output = join(root, 'bundle');
  const manifest = exportProjectBackup({ runtime, projectRoot, output });
  expect(manifest.resources).toEqual([]);
  expect(manifest.contentClasses).toEqual([]);
  expect(lstatSync(join(output, 'resources')).isDirectory()).toBe(true);
  expect(() => inspectProjectBackup(output)).not.toThrow();
});

test('export runs the full bundle inspection before publication and rolls back failures', () => {
  const { root, runtime, projectRoot } = fixture();
  initTask(runtime, {
    project: projectRoot,
    id: 'source-task',
    objective: 'Validate the exported bundle',
    acceptance: ['Inspect before publish'],
    nextAction: 'Verify the bundle',
  });
  const memoryRoot = resolveMemoryRoot(runtime, projectRoot);
  mkdirSync(join(memoryRoot, 'distilled'), { recursive: true });
  writeFileSync(join(memoryRoot, 'distilled', 'example.md'), memoryDocument('Example finding'));
  const output = join(root, 'bundle');
  expect(() =>
    exportProjectBackup({
      runtime,
      projectRoot,
      output,
      beforePublish: (target) => {
        writeFileSync(join(target, 'resources', 'distilled', 'example.md'), 'corrupted');
      },
    }),
  ).toThrow(/digest/i);
  expect(existsSync(output)).toBe(false);
});

test('manifest validation secret-scans every resource path', () => {
  const { root, runtime, projectRoot } = fixture();
  initTask(runtime, {
    project: projectRoot,
    id: 'source-task',
    objective: 'Scan resource paths',
    acceptance: ['Reject secret paths'],
    nextAction: 'Verify the scan',
  });
  const memoryRoot = resolveMemoryRoot(runtime, projectRoot);
  mkdirSync(join(memoryRoot, 'distilled'), { recursive: true });
  writeFileSync(join(memoryRoot, 'distilled', 'example.md'), memoryDocument('Example finding'));
  const output = join(root, 'bundle');
  exportProjectBackup({ runtime, projectRoot, output });

  const manifestPath = join(output, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ProjectBackupManifest;
  const resource = manifest.resources.find((entry) => entry.path === 'distilled/example.md');
  if (!resource) throw new Error('Expected durable resource');
  const secretPath = 'distilled/ghp_abcdefghijklmnopqrstuvwxyz123456.md';
  renameSync(
    join(output, 'resources', 'distilled', 'example.md'),
    join(output, 'resources', ...secretPath.split('/')),
  );
  resource.path = secretPath;
  manifest.sourceDigest = backupSourceDigest(manifest.resources);
  manifest.bundleDigest = backupBundleDigest(manifest);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  expect(() => inspectProjectBackup(output)).toThrow(/secret/i);
});

test('publication rollback refuses to delete an output directory replaced mid-publish', () => {
  const { root, runtime, projectRoot } = fixture();
  initTask(runtime, {
    project: projectRoot,
    id: 'source-task',
    objective: 'Guard publication rollback',
    acceptance: ['Keep replaced directories'],
    nextAction: 'Verify rollback identity',
  });
  const memoryRoot = resolveMemoryRoot(runtime, projectRoot);
  mkdirSync(join(memoryRoot, 'distilled'), { recursive: true });
  writeFileSync(join(memoryRoot, 'distilled', 'example.md'), memoryDocument('Example finding'));
  const output = join(root, 'bundle');
  expect(() =>
    exportProjectBackup({
      runtime,
      projectRoot,
      output,
      beforePublish: (target) => {
        rmSync(target, { recursive: true, force: true });
        mkdirSync(target, { recursive: true });
        writeFileSync(join(target, 'replacement-marker'), 'not our claim');
        throw new Error('injected directory replacement');
      },
    }),
  ).toThrow(/rollback is incomplete/);
  expect(existsSync(join(output, 'replacement-marker'))).toBe(true);
});
