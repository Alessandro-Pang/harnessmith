import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { createProjectGitBudget, projectGitRaw } from '../project-git.js';
import { projectSnapshotWithBudget, statusRawByteLimit } from '../project-snapshot.js';
import {
  localWorkspaceDigest,
  workspaceDigest,
  workspaceDigestByteLimit,
  workspaceDigestFileLimit,
} from '../project-workspace-digest.js';
import { hashWorkspacePaths, WorkspaceBudgetExceededError } from '../project-workspace-hash.js';

/**
 * Real oversized-input behavior: the producer caps Git stdout, the aggregate
 * byte budget is enforced while hashing (not after a full 128 MiB file read),
 * and the local fallback uses the same 5000 files / 32 MiB contract with
 * structural budget-exhausted/unavailable reporting instead of a silent null.
 */

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function gitProject(root: string): string {
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  execFileSync('git', ['-C', project, 'init', '-q']);
  execFileSync('git', ['-C', project, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', project, 'config', 'user.name', 'Test']);
  writeFileSync(join(project, 'tracked.txt'), 'base');
  execFileSync('git', ['-C', project, 'add', '.']);
  execFileSync('git', ['-C', project, 'commit', '-qm', 'base']);
  return project;
}

test('a 40 MiB changed file stops hashing at the 32 MiB aggregate budget', () => {
  const project = gitProject(tempRoot('kyrbis-ws-big-file-'));
  writeFileSync(join(project, 'huge.bin'), Buffer.alloc(40 * 1024 * 1024, 0x61));
  const report = workspaceDigest(project, createProjectGitBudget({}));
  assert.equal(report.status, 'budget-exhausted');
  assert.equal(report.digest, null);
  assert.ok(
    report.bytesHashed <= workspaceDigestByteLimit,
    `bytesHashed ${report.bytesHashed} must not exceed the aggregate budget ${workspaceDigestByteLimit}`,
  );
  assert.match(report.reason ?? '', /byte budget/i);
});

test('the producer caps Git stdout instead of buffering the full output', () => {
  const project = gitProject(tempRoot('kyrbis-ws-producer-'));
  writeFileSync(join(project, 'big.bin'), Buffer.alloc(2 * 1024 * 1024, 0x62));
  execFileSync('git', ['-C', project, 'add', '.']);
  execFileSync('git', ['-C', project, 'commit', '-qm', 'big']);
  const budget = createProjectGitBudget({});
  assert.throws(
    () => projectGitRaw(project, ['show', 'HEAD:big.bin'], budget, 1024 * 1024),
    /producer budget/i,
  );
  assert.equal(budget.exhausted, true);
  // Under the cap the same read succeeds and returns the exact bytes.
  const ok = projectGitRaw(
    project,
    ['show', 'HEAD:big.bin'],
    createProjectGitBudget({}),
    4 * 1024 * 1024,
  );
  assert.equal(ok?.length, 2 * 1024 * 1024);
});

test('snapshot status output beyond 1 MiB is truncated at the producer and reported', () => {
  const project = gitProject(tempRoot('kyrbis-ws-status-'));
  // ~890-byte staged paths: 1250 entries push `git status --short` past 1 MiB
  // while each absolute path stays under the macOS 1024-byte PATH_MAX.
  const component = 'd'.repeat(220);
  for (let index = 0; index < 1250; index += 1) {
    const directory = join(project, component, component, component, component);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `f${String(index).padStart(4, '0')}`), 'x');
  }
  execFileSync('git', ['-C', project, 'add', '.']);
  const result = projectSnapshotWithBudget(project);
  assert.equal(result.statusRawTruncated, true);
  assert.ok(result.statusRawBytes <= statusRawByteLimit);
  assert.equal(result.snapshot.dirty, null);
  assert.deepEqual(result.snapshot.status, []);
  assert.equal(result.workspace.status, 'budget-exhausted');
  assert.equal(result.workspace.digest, null);
});

test('the file-count budget still reports structurally beyond 5000 changed files', () => {
  const project = gitProject(tempRoot('kyrbis-ws-many-files-'));
  const directory = join(project, 'many');
  mkdirSync(directory);
  for (let index = 0; index < workspaceDigestFileLimit + 1; index += 1) {
    writeFileSync(join(directory, `f${index}.txt`), 'x');
  }
  const report = workspaceDigest(project, createProjectGitBudget({}));
  assert.equal(report.status, 'budget-exhausted');
  assert.equal(report.changedFiles, workspaceDigestFileLimit + 1);
  assert.match(report.reason ?? '', /file budget/i);
});

test('local fallback enforces the unified 5000-entry budget with a structural report', () => {
  const root = tempRoot('kyrbis-ws-local-entries-');
  const directory = join(root, 'plain');
  mkdirSync(directory);
  for (let index = 0; index < workspaceDigestFileLimit + 1; index += 1) {
    writeFileSync(join(directory, `f${index}.txt`), 'x');
  }
  const report = localWorkspaceDigest(directory);
  assert.equal(report.status, 'budget-exhausted');
  assert.equal(report.digest, null);
  assert.equal(report.fileLimit, workspaceDigestFileLimit);
  assert.equal(report.byteLimit, workspaceDigestByteLimit);
  assert.ok(report.reason);
});

test('local fallback enforces the unified 32 MiB byte budget', () => {
  const root = tempRoot('kyrbis-ws-local-bytes-');
  const directory = join(root, 'plain');
  mkdirSync(directory);
  writeFileSync(join(directory, 'huge.bin'), Buffer.alloc(33 * 1024 * 1024, 0x63));
  const report = localWorkspaceDigest(directory);
  assert.equal(report.status, 'budget-exhausted');
  assert.equal(report.digest, null);
  assert.ok(report.bytesHashed <= workspaceDigestByteLimit);
});

test('local fallback succeeds within budget and reports unavailable with a reason on errors', () => {
  const root = tempRoot('kyrbis-ws-local-ok-');
  const directory = join(root, 'plain');
  mkdirSync(directory);
  writeFileSync(join(directory, 'small.txt'), 'content');
  const ok = localWorkspaceDigest(directory);
  assert.equal(ok.status, 'ok');
  assert.match(ok.digest ?? '', /^sha256:[0-9a-f]{64}$/);
  assert.ok(ok.bytesHashed > 0);

  const missing = localWorkspaceDigest(join(root, 'does-not-exist'));
  assert.equal(missing.status, 'unavailable');
  assert.equal(missing.digest, null);
  assert.ok(missing.reason);
});

test('two ~12 MiB files under the 32 MiB aggregate budget hash completely', () => {
  const root = tempRoot('kyrbis-ws-two-files-');
  const chunk = Buffer.alloc(12 * 1024 * 1024, 0x64);
  writeFileSync(join(root, 'a.bin'), chunk);
  writeFileSync(join(root, 'b.bin'), chunk);
  const counter = { bytes: 0 };
  const hex = hashWorkspacePaths(
    root,
    ['a.bin', 'b.bin'],
    Buffer.from('status'),
    Buffer.from('index'),
    {
      maxFileBytes: 128 * 1024 * 1024,
      maxBytes: workspaceDigestByteLimit,
      deadline: Date.now() + 30_000,
    },
    counter,
  );
  assert.match(hex, /^[0-9a-f]{64}$/);
  assert.equal(counter.bytes, 24 * 1024 * 1024);
});

test('two ~12 MiB changed files stay within the aggregate budget end-to-end', () => {
  const project = gitProject(tempRoot('kyrbis-ws-two-big-'));
  writeFileSync(join(project, 'a.bin'), Buffer.alloc(12 * 1024 * 1024, 0x66));
  writeFileSync(join(project, 'b.bin'), Buffer.alloc(12 * 1024 * 1024, 0x67));
  const report = workspaceDigest(project, createProjectGitBudget({}));
  assert.equal(report.status, 'ok');
  assert.ok(report.bytesHashed >= 24 * 1024 * 1024);
  assert.ok(report.bytesHashed <= workspaceDigestByteLimit);
  assert.match(report.digest ?? '', /^sha256:[0-9a-f]{64}$/);
});

test('a true aggregate overflow still hard-stops at the absolute budget', () => {
  const root = tempRoot('kyrbis-ws-three-files-');
  const chunk = Buffer.alloc(12 * 1024 * 1024, 0x65);
  for (const name of ['a.bin', 'b.bin', 'c.bin']) writeFileSync(join(root, name), chunk);
  const counter = { bytes: 0 };
  assert.throws(
    () =>
      hashWorkspacePaths(
        root,
        ['a.bin', 'b.bin', 'c.bin'],
        Buffer.from('status'),
        Buffer.from('index'),
        {
          maxFileBytes: 128 * 1024 * 1024,
          maxBytes: workspaceDigestByteLimit,
          deadline: Date.now() + 30_000,
        },
        counter,
      ),
    WorkspaceBudgetExceededError,
  );
  assert.ok(
    counter.bytes <= workspaceDigestByteLimit,
    `bytesHashed ${counter.bytes} must not exceed the aggregate budget`,
  );
});

test('the per-file cap still applies when the aggregate budget is large', () => {
  const root = tempRoot('kyrbis-ws-per-file-');
  writeFileSync(join(root, 'big.bin'), Buffer.alloc(12 * 1024 * 1024, 0x68));
  const counter = { bytes: 0 };
  assert.throws(
    () =>
      hashWorkspacePaths(
        root,
        ['big.bin'],
        Buffer.from('status'),
        Buffer.from('index'),
        {
          maxFileBytes: 8 * 1024 * 1024,
          maxBytes: workspaceDigestByteLimit,
          deadline: Date.now() + 30_000,
        },
        counter,
      ),
    WorkspaceBudgetExceededError,
  );
  assert.equal(counter.bytes, 0);
});
