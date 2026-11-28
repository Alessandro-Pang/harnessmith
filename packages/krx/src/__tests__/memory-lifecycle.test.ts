import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import lockfile from 'proper-lockfile';
import { onTestFinished, test } from 'vitest';
import { initGlobal } from '../commands/init.js';
import { memoryCheck } from '../commands/memory/memory.js';
import { archiveMemory, supersedeMemory } from '../commands/memory/memory-lifecycle.js';
import { memoryMaintenance } from '../commands/memory/memory-maintenance.js';
import { inputContentDigest } from '../lib/memory/input/memory-input.js';
import { memoryMaintenanceWarnings } from '../lib/memory/maintenance/memory-maintenance.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-memory-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function memoryDocument(title: string, body = ''): string {
  return [
    '---',
    `title: ${title}`,
    `description: ${title} memory`,
    'type: working-note',
    'memory-kind: episode',
    'status: active',
    'owners: [test-owner]',
    'created: 2026-08-19',
    'updated: 2026-08-19',
    'project: test',
    'tags: [test]',
    'scope: []',
    'source-refs: []',
    'source-of-truth: false',
    'schema-version: 1',
    '---',
    '',
    body,
    '',
  ].join('\n');
}

test('memory maintenance reports unindexed, expired, and closed candidates', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root);
  initGlobal(runtime, capturedIo());
  writeFileSync(join(runtime.memoryHome, 'orphan.md'), memoryDocument('Orphan'));
  writeFileSync(
    join(runtime.memoryHome, 'expired.md'),
    memoryDocument('Expired')
      .replace('memory-kind: episode', 'memory-kind: working')
      .replace('schema-version: 1', 'expires: 2000-01-01\nschema-version: 1'),
  );
  writeFileSync(
    join(runtime.memoryHome, 'closed.md'),
    memoryDocument('Closed').replace('status: active', 'status: complete'),
  );
  const report = memoryMaintenance(runtime, 'global', { json: true }, capturedIo());
  assert.deepEqual(report.unindexed, ['expired.md', 'orphan.md']);
  assert.deepEqual(report.expiredWorking, ['expired.md']);
  assert.deepEqual(report.closed, ['closed.md']);
});

test('memory maintenance surfaces generic-action and workstream inputs for review', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root);
  initGlobal(runtime, capturedIo());
  const inputDocument = (title: string, content: string) =>
    memoryDocument(title, `# 原始输入\n\n${content}`)
      .replace('type: working-note', 'type: user-input')
      .replace('memory-kind: episode', 'memory-kind: input')
      .replace(
        'schema-version: 1',
        [
          'input-source: chat',
          `content-digest: sha256:${inputContentDigest(`${content}\n`, 'chat', true)}`,
          'verbatim: true',
          'input-schema-version: 2',
          'input-purpose: explicit-retain',
          'retention: durable',
          `document-purpose: ${title}`,
          'document-purpose-schema-version: 1',
          'schema-version: 1',
        ].join('\n'),
      );
  writeFileSync(join(runtime.memoryHome, 'generic-submit.md'), inputDocument('Submit', '提交'));
  writeFileSync(
    join(runtime.memoryHome, 'release-risk.md'),
    inputDocument('Release risk', 'Accept the release risk.')
      .replace('input-purpose: explicit-retain', 'input-purpose: risk-decision')
      .replace('retention: durable', 'retention: workstream\nworkstream: release-0-7-1'),
  );

  const report = memoryMaintenance(runtime, 'global', { json: true }, capturedIo());

  assert.equal(report.activeInputCount, 2);
  assert.deepEqual(report.genericActionInputs, ['generic-submit.md']);
  assert.deepEqual(report.workstreamInputs, ['release-risk.md']);
  assert.deepEqual(memoryMaintenanceWarnings(report).slice(-2), [
    'generic action input: generic-submit.md',
    'active workstream input: release-risk.md',
  ]);
});

test('memory maintenance reports duplicate active titles and supersession cycles', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root);
  initGlobal(runtime, capturedIo());
  writeFileSync(join(runtime.memoryHome, 'duplicate-a.md'), memoryDocument('Duplicate'));
  writeFileSync(join(runtime.memoryHome, 'duplicate-b.md'), memoryDocument('Duplicate'));
  writeFileSync(join(runtime.memoryHome, 'another-a.md'), memoryDocument('Another'));
  writeFileSync(join(runtime.memoryHome, 'another-b.md'), memoryDocument('Another'));
  writeFileSync(
    join(runtime.memoryHome, 'cycle-a.md'),
    memoryDocument('Cycle A')
      .replace('status: active', 'status: superseded')
      .replace('schema-version: 1', 'superseded-by: memory:cycle-b\nschema-version: 1'),
  );
  writeFileSync(
    join(runtime.memoryHome, 'cycle-b.md'),
    memoryDocument('Cycle B')
      .replace('status: active', 'status: superseded')
      .replace('schema-version: 1', 'superseded-by: memory:cycle-a\nschema-version: 1'),
  );

  const io = capturedIo();
  const report = memoryMaintenance(runtime, 'global', { json: false }, io);

  assert.deepEqual(report.duplicateTitles, [
    { title: 'Another', paths: ['another-a.md', 'another-b.md'] },
    { title: 'Duplicate', paths: ['duplicate-a.md', 'duplicate-b.md'] },
  ]);
  assert.deepEqual(report.supersessionCycles, [['cycle-a.md', 'cycle-b.md', 'cycle-a.md']]);
  assert.deepEqual(memoryMaintenanceWarnings(report), [
    'archive candidate: cycle-a.md',
    'archive candidate: cycle-b.md',
    'duplicate title: Another (another-a.md, another-b.md)',
    'duplicate title: Duplicate (duplicate-a.md, duplicate-b.md)',
    'supersession cycle: cycle-a.md -> cycle-b.md -> cycle-a.md',
    'duplicate purpose: Another (another-a.md, another-b.md)',
    'duplicate purpose: Duplicate (duplicate-a.md, duplicate-b.md)',
  ]);
  assert.match(io.logs.join('\n'), /Duplicate active titles: 2/);
  assert.match(io.logs.join('\n'), /Supersession cycles: 1/);
});

test('memory mutations reject concurrent writers through the shared root lock', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root);
  initGlobal(runtime, capturedIo());
  writeFileSync(join(runtime.memoryHome, 'source.md'), memoryDocument('Source'));
  writeFileSync(join(runtime.memoryHome, 'replacement.md'), memoryDocument('Replacement'));
  const release = lockfile.lockSync(runtime.memoryHome, { realpath: false });
  onTestFinished(() => release());

  assert.throws(
    () => supersedeMemory(runtime, 'global', 'source', 'replacement', capturedIo()),
    /memory is being updated/i,
  );
  assert.match(readFileSync(join(runtime.memoryHome, 'source.md'), 'utf8'), /status: active/);
});

test('memory archive participates in the shared root lock', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root);
  initGlobal(runtime, capturedIo());
  const source = join(runtime.memoryHome, 'closed.md');
  writeFileSync(source, memoryDocument('Closed').replace('status: active', 'status: complete'));
  const release = lockfile.lockSync(runtime.memoryHome, { realpath: false });
  onTestFinished(() => release());

  assert.throws(
    () => archiveMemory(runtime, 'global', 'closed', {}, capturedIo()),
    /memory is being updated/i,
  );
  assert.equal(existsSync(source), true);
  assert.equal(existsSync(join(runtime.memoryHome, '_archive')), false);
});

test('memory supersede and archive maintain links and move only closed documents', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root);
  initGlobal(runtime, capturedIo());
  const current = join(runtime.memoryHome, 'current.md');
  const previous = join(runtime.memoryHome, 'previous.md');
  writeFileSync(current, memoryDocument('Current'));
  writeFileSync(previous, memoryDocument('Previous'));

  supersedeMemory(runtime, 'global', 'previous', 'current', capturedIo());
  assert.match(readFileSync(previous, 'utf8'), /status: superseded/);
  assert.match(readFileSync(previous, 'utf8'), /superseded-by: memory:current/);
  const archived = archiveMemory(runtime, 'global', 'previous', {}, capturedIo());
  assert.equal(existsSync(previous), false);
  assert.equal(existsSync(archived), true);
  assert.match(readFileSync(archived, 'utf8'), /status: archived/);
  assert.throws(
    () => archiveMemory(runtime, 'global', 'current', {}, capturedIo()),
    /active memory requires --force/,
  );
  memoryCheck(runtime, 'global', capturedIo());
});

test('memory archive rejects inbound references from archived documents', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root);
  initGlobal(runtime, capturedIo());
  const source = join(runtime.memoryHome, 'closed.md');
  writeFileSync(source, memoryDocument('Closed').replace('status: active', 'status: complete'));
  const archivedReference = join(runtime.memoryHome, '_archive', '2026', '01', 'reference.md');
  mkdirSync(dirname(archivedReference), { recursive: true });
  writeFileSync(
    archivedReference,
    memoryDocument('Archived reference', 'See memory:closed').replace(
      'status: active',
      'status: archived',
    ),
  );
  memoryCheck(runtime, 'global', capturedIo());

  assert.throws(
    () => archiveMemory(runtime, 'global', 'closed', {}, capturedIo()),
    /memory is still referenced/i,
  );
  assert.equal(existsSync(source), true);
  memoryCheck(runtime, 'global', capturedIo());
});

test('memory archive matches complete reference tokens instead of path prefixes', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root);
  initGlobal(runtime, capturedIo());
  const source = join(runtime.memoryHome, 'closed.md');
  writeFileSync(source, memoryDocument('Closed').replace('status: active', 'status: complete'));
  writeFileSync(join(runtime.memoryHome, 'closed-longer.md'), memoryDocument('Closed longer'));
  writeFileSync(
    join(runtime.memoryHome, 'reference.md'),
    memoryDocument('Reference', 'See memory:closed-longer'),
  );

  const archived = archiveMemory(runtime, 'global', 'closed', {}, capturedIo());
  assert.equal(existsSync(source), false);
  assert.equal(existsSync(archived), true);
  memoryCheck(runtime, 'global', capturedIo());
});
