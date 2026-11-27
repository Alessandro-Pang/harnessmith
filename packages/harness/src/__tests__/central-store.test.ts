import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { runCli } from '../cli.js';
import { initTask } from '../commands/task/task.js';
import { resolveProjectMemoryContext } from '../lib/memory/project-memory-context.js';
import { readProjectBinding } from '../lib/memory/project-registry-files.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { applyProjectMemoryMigration } from '../lib/project/project-memory-migration.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-central-store-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  initTask(runtime, {
    project: projectRoot,
    id: 'central-task',
    objective: 'Migrate the complete Memory root',
    acceptance: ['Reverify in the central store'],
    nextAction: 'Verify migration',
  });
  mkdirSync(join(projectRoot, '.agent-docs', 'distilled'), { recursive: true });
  writeFileSync(
    join(projectRoot, '.agent-docs', 'distilled', 'example.md'),
    `---
title: Central finding
description: Central finding validates whole-root migration
type: distilled-memory
memory-kind: distilled
status: active
owners: [test-owner]
created: '2026-11-22'
updated: '2026-11-22'
project: checkout
tags: [central]
scope: []
source-refs: []
source-of-truth: false
schema-version: 1
---

# Central finding

Legacy bytes must be preserved.
`,
  );
  return { root, runtime, projectRoot };
}

function command(runtime: ReturnType<typeof harnessRuntime>, args: string[]) {
  const io = capturedIo();
  const code = runCli(args, { runtime, io });
  if (code !== 0) throw new Error(io.errors.join('\n') || `Command failed: ${args.join(' ')}`);
  return JSON.parse(io.logs.join('\n')) as Record<string, unknown>;
}

test('project store init is idempotent and writes a valid manifest', () => {
  const { runtime } = fixture();
  const first = command(runtime, ['project', 'store', 'init', '--json']);
  expect(first).toMatchObject({ action: 'initialized', storeId: expect.any(String) });
  const second = command(runtime, ['project', 'store', 'init', '--json']);
  expect(second).toMatchObject({ action: 'unchanged', storeId: first.storeId });
  const manifest = JSON.parse(
    readFileSync(join(String(first.storeRoot), '.harnessmith-store.json'), 'utf8'),
  ) as { schemaVersion: number; storeId: string };
  expect(manifest).toMatchObject({ schemaVersion: 1, storeId: first.storeId });
});

test('migration and rollback preserve legacy bytes and switch only explicit bindings', () => {
  const { runtime, projectRoot } = fixture();
  command(runtime, ['project', 'store', 'init', '--json']);
  const proposal = command(runtime, ['project', 'migrate', projectRoot, '--json']);
  expect(proposal).toMatchObject({ action: 'migrate-to-central', proposalId: expect.any(String) });
  const legacyDocument = readFileSync(join(projectRoot, '.agent-docs', 'distilled', 'example.md'));

  const migrated = command(runtime, [
    'project',
    'migrate',
    projectRoot,
    '--proposal',
    String(proposal.proposalId),
    '--yes',
    '--json',
  ]);
  expect(migrated).toMatchObject({ action: 'migrated', proposalId: proposal.proposalId });
  const central = resolveProjectMemoryContext(runtime, projectRoot);
  expect(central).toMatchObject({ rootKind: 'central-project', resolution: 'bound' });
  expect(readFileSync(join(central.memoryRoot, 'distilled', 'example.md'))).toEqual(legacyDocument);
  expect(readFileSync(join(projectRoot, '.agent-docs', 'distilled', 'example.md'))).toEqual(
    legacyDocument,
  );
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).toBe('central');
  expect(existsSync(join(central.memoryRoot, '.gitignore'))).toBe(false);
  initializeProjectMemory(runtime, projectRoot);
  expect(existsSync(join(central.memoryRoot, '.gitignore'))).toBe(false);
  expect(existsSync(join(central.memoryRoot, '.ignore'))).toBe(false);
  expect(command(runtime, ['project', 'verify', projectRoot, '--json'])).toMatchObject({
    valid: true,
    rootKind: 'central-project',
  });

  const rolledBack = command(runtime, [
    'project',
    'migrate',
    projectRoot,
    '--rollback',
    String(proposal.proposalId),
    '--yes',
    '--json',
  ]);
  expect(rolledBack).toMatchObject({ action: 'rolled-back' });
  expect(resolveProjectMemoryContext(runtime, projectRoot)).toMatchObject({
    rootKind: 'legacy-project',
    memoryRoot: join(projectRoot, '.agent-docs'),
  });
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).toBe('legacy');
});

test('migration rejects source drift without publishing a target', () => {
  const { runtime, projectRoot } = fixture();
  command(runtime, ['project', 'store', 'init', '--json']);
  const proposal = command(runtime, ['project', 'migrate', projectRoot, '--json']);
  writeFileSync(
    join(projectRoot, '.agent-docs', 'distilled', 'example.md'),
    `${readFileSync(join(projectRoot, '.agent-docs', 'distilled', 'example.md'), 'utf8')}\nChanged after proposal.\n`,
  );
  expect(() =>
    command(runtime, [
      'project',
      'migrate',
      projectRoot,
      '--proposal',
      String(proposal.proposalId),
      '--yes',
      '--json',
    ]),
  ).toThrow(/stale|changed/i);
  expect(existsSync(String(proposal.targetMemoryRoot))).toBe(false);
});

test('rollback refuses to hide central changes made after migration', () => {
  const { runtime, projectRoot } = fixture();
  command(runtime, ['project', 'store', 'init', '--json']);
  const proposal = command(runtime, ['project', 'migrate', projectRoot, '--json']);
  command(runtime, [
    'project',
    'migrate',
    projectRoot,
    '--proposal',
    String(proposal.proposalId),
    '--yes',
    '--json',
  ]);
  writeFileSync(
    join(String(proposal.targetMemoryRoot), 'distilled', 'example.md'),
    `${readFileSync(join(String(proposal.targetMemoryRoot), 'distilled', 'example.md'), 'utf8')}\nCentral-only change.\n`,
  );
  expect(() =>
    command(runtime, [
      'project',
      'migrate',
      projectRoot,
      '--rollback',
      String(proposal.proposalId),
      '--yes',
      '--json',
    ]),
  ).toThrow(/changed|conflict/i);
  expect(
    readFileSync(join(String(proposal.targetMemoryRoot), 'distilled', 'example.md'), 'utf8'),
  ).toContain('Central-only change.');
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).toBe('central');
});

test('a crash before binding publication quarantines the target and preserves legacy resolution', () => {
  const { runtime, projectRoot } = fixture();
  command(runtime, ['project', 'store', 'init', '--json']);
  const proposal = command(runtime, ['project', 'migrate', projectRoot, '--json']);
  expect(() =>
    applyProjectMemoryMigration(runtime, projectRoot, String(proposal.proposalId), {
      beforeBinding: () => {
        throw new Error('Injected binding crash');
      },
    }),
  ).toThrow(/binding crash/i);
  expect(existsSync(String(proposal.targetMemoryRoot))).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)?.memoryLayout).not.toBe('central');
  expect(resolveProjectMemoryContext(runtime, projectRoot)).toMatchObject({
    rootKind: 'legacy-project',
    memoryRoot: join(projectRoot, '.agent-docs'),
  });
  const trash = join(
    String(proposal.targetMemoryRoot),
    '..',
    '..',
    '..',
    '.trash',
    String(proposal.proposalId).replace(/[^a-zA-Z0-9]/g, ''),
    'agent-docs',
  );
  expect(existsSync(trash)).toBe(true);
});
