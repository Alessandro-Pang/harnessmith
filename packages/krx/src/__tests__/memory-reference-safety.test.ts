import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { initProject } from '../commands/init.js';
import { memoryCheck, memoryList, memorySearch } from '../commands/memory/memory.js';
import { archiveMemory } from '../commands/memory/memory-lifecycle.js';
import { memoryMaintenance } from '../commands/memory/memory-maintenance.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-memory-reference-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function memoryDocument(title: string): string {
  return `---
title: ${title}
description: ${title} memory
type: session-handoff
memory-kind: episode
status: active
owners: [test-owner]
created: 2026-08-19
updated: 2026-08-19
project: test
tags: [test]
scope: []
source-refs: []
source-of-truth: false
schema-version: 1
---
`;
}

test.skipIf(process.platform !== 'linux')(
  'portable validation rejects distinct Linux paths that collide after case folding',
  () => {
    const root = fixture();
    const project = join(root, 'project');
    mkdirSync(project, { recursive: true });
    execFileSync('git', ['-C', project, 'init', '-q']);
    const runtime = harnessRuntime(root);
    initProject(runtime, project, capturedIo());
    const memoryRoot = resolveMemoryRoot(runtime, project);
    const lower = join(memoryRoot, 'case.md');
    const upper = join(memoryRoot, 'CASE.md');
    writeFileSync(lower, memoryDocument('Lower case path'));
    writeFileSync(upper, memoryDocument('Upper case path'));
    const core = join(memoryRoot, 'core.md');
    writeFileSync(
      core,
      `${readFileSync(core, 'utf8')}\n- lower memory:case\n- upper memory:CASE\n`,
    );

    const validation = capturedIo();
    assert.throws(() => memoryCheck(runtime, project, validation), /issue/i);
    assert.match(validation.errors.join('\n'), /portable memory path collision/i);
    assert.throws(
      () => archiveMemory(runtime, project, 'case', { force: true }, capturedIo()),
      /memory check failed/i,
    );
    assert.match(readFileSync(lower, 'utf8'), /Lower case path/);
    assert.match(readFileSync(upper, 'utf8'), /Upper case path/);
  },
);

test('read-only memory commands reject a symlinked memory root', () => {
  const root = fixture();
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  execFileSync('git', ['-C', project, 'init', '-q']);
  const runtime = harnessRuntime(root);
  initProject(runtime, project, capturedIo());
  const memoryRoot = resolveMemoryRoot(runtime, project);
  const outside = join(root, 'outside-memory');
  renameSync(memoryRoot, outside);
  symlinkSync(outside, memoryRoot, 'dir');

  for (const operation of [
    () => memoryList(runtime, project, capturedIo()),
    () => memoryCheck(runtime, project, capturedIo()),
    () => memorySearch(runtime, project, 'Memory Core', capturedIo()),
    () => memoryMaintenance(runtime, project, {}, capturedIo()),
  ]) {
    assert.throws(operation, /symbolic link/i);
  }
});
