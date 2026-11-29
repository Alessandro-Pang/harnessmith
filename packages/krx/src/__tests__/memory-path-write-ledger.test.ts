import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { canonicalTaskLedgerId, validateTaskLedgerMemory } from '../lib/contract/task-ledger.js';
import {
  MemoryPathError,
  managedMemoryEntries,
  markdownFiles,
  memoryDocumentPath,
  memoryReference,
  resolveMemoryRoot,
} from '../lib/memory/core/memory-path.js';
import {
  assertExactFileState,
  cleanupTrackedDirectories,
  output,
  restoreExactFileState,
  snapshotDirectoryIdentity,
  writeValidated,
} from '../lib/memory/core/memory-write.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'krx-path-write-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function ledgerMetadata(
  taskId: string,
  overrides: Record<string, unknown> = {},
): Map<string, unknown> {
  return new Map<string, unknown>([
    ['type', 'working-note'],
    ['memory-kind', 'working'],
    ['tags', ['task-ledger']],
    ['source-refs', [`task:${taskId}`]],
    ...Object.entries(overrides),
  ]);
}

test('task ledger identity accepts canonical live and archived progress paths only', () => {
  const root = tempRoot();
  const live = join(root, 'working', 'alpha', 'progress.md');
  assert.equal(canonicalTaskLedgerId(root, live, ledgerMetadata('alpha')), 'alpha');
  const archived = join(root, '_archive', '2026', '11', 'working', 'alpha', 'progress.md');
  assert.equal(canonicalTaskLedgerId(root, archived, ledgerMetadata('alpha')), 'alpha');

  const invalidMonth = join(root, '_archive', '2026', '13', 'working', 'alpha', 'progress.md');
  assert.equal(canonicalTaskLedgerId(root, invalidMonth, ledgerMetadata('alpha')), undefined);
  assert.equal(
    canonicalTaskLedgerId(root, live, ledgerMetadata('alpha', { type: 'decision' })),
    undefined,
  );
  assert.equal(
    canonicalTaskLedgerId(root, live, ledgerMetadata('alpha', { 'memory-kind': 'distilled' })),
    undefined,
  );
  assert.equal(
    canonicalTaskLedgerId(
      root,
      join(root, 'distilled', 'alpha', 'progress.md'),
      ledgerMetadata('alpha'),
    ),
    undefined,
  );
  assert.equal(
    canonicalTaskLedgerId(root, live, ledgerMetadata('alpha', { 'source-refs': ['task:other'] })),
    undefined,
  );
  assert.equal(
    canonicalTaskLedgerId(root, live, ledgerMetadata('alpha', { 'source-refs': [] })),
    undefined,
  );
  assert.equal(
    canonicalTaskLedgerId(root, join(root, 'working', 'con', 'progress.md'), ledgerMetadata('con')),
    undefined,
  );
  assert.equal(canonicalTaskLedgerId(root, live, new Map([['type', 'working-note']])), undefined);

  const io = capturedIo();
  assert.equal(validateTaskLedgerMemory(root, live, ledgerMetadata('alpha'), io), 0);
  assert.deepEqual(io.errors, []);
  const invalid = capturedIo();
  assert.equal(
    validateTaskLedgerMemory(
      root,
      join(root, 'distilled', 'note.md'),
      ledgerMetadata('alpha'),
      invalid,
    ),
    1,
  );
  assert.match(invalid.errors.join('\n'), /canonical live or archived progress path/);
  const untagged = capturedIo();
  assert.equal(validateTaskLedgerMemory(root, live, new Map([['tags', ['other']]]), untagged), 0);
});

test('managed memory discovery excludes host-evals and rejects special files and deep trees', () => {
  const root = tempRoot();
  writeFileSync(join(root, 'note.md'), 'note');
  mkdirSync(join(root, 'host-evals'), { recursive: true });
  writeFileSync(join(root, 'host-evals', 'evidence.md'), 'isolated');
  const entries = managedMemoryEntries(root);
  assert.ok(entries.some((entry) => entry.path === join(root, 'note.md')));
  assert.ok(!entries.some((entry) => entry.path.includes('host-evals')));
  assert.deepEqual(markdownFiles(root, { entries }), [join(root, 'note.md')]);

  const special = tempRoot();
  execFileSync('mkfifo', [join(special, 'pipe.md')]);
  assert.throws(
    () => managedMemoryEntries(special),
    (error: unknown) => error instanceof MemoryPathError && error.code === 'special-file',
  );

  const deep = tempRoot();
  let current = deep;
  for (let index = 0; index < 70; index += 1) {
    current = join(current, `level-${index}`);
    mkdirSync(current);
  }
  assert.throws(
    () => managedMemoryEntries(deep),
    (error: unknown) => error instanceof MemoryPathError && error.code === 'depth-budget',
  );

  assert.throws(() => managedMemoryEntries(join(root, 'absent')), /does not exist/);
});

test('markdown discovery enforces canonical extensions, archive filtering and byte budgets', () => {
  const root = tempRoot();
  writeFileSync(join(root, 'upper.MD'), 'not canonical');
  assert.throws(() => markdownFiles(root), /extension is not canonical/);
  rmSync(join(root, 'upper.MD'));

  mkdirSync(join(root, '_archive', '2026', '11'), { recursive: true });
  writeFileSync(join(root, '_archive', '2026', '11', 'old.md'), 'old');
  writeFileSync(join(root, 'live.md'), 'live');
  assert.deepEqual(markdownFiles(root, { archive: false }), [join(root, 'live.md')]);
  assert.equal(markdownFiles(root).length, 2);

  const oversized = tempRoot();
  writeFileSync(join(oversized, 'big.md'), 'x'.repeat(2 * 1024 * 1024 + 1));
  assert.throws(
    () => markdownFiles(oversized),
    (error: unknown) => error instanceof MemoryPathError && error.code === 'byte-budget',
  );

  const linked = tempRoot();
  writeFileSync(join(linked, 'target.md'), 'target');
  symlinkSync(join(linked, 'target.md'), join(linked, 'alias.md'));
  assert.throws(() => managedMemoryEntries(linked), /symbolic link/);
});

test('memoryDocumentPath resolves canonical references and rejects every escape', () => {
  const root = tempRoot();
  mkdirSync(join(root, 'distilled'), { recursive: true });
  writeFileSync(join(root, 'distilled', 'note.md'), 'note');
  const entries = managedMemoryEntries(root);
  assert.equal(
    memoryDocumentPath(root, 'distilled/note', entries),
    join(root, 'distilled', 'note.md'),
  );
  assert.equal(
    memoryDocumentPath(root, 'memory:distilled/note.md', entries),
    join(root, 'distilled', 'note.md'),
  );
  assert.equal(memoryReference(root, join(root, 'distilled', 'note.md')), 'distilled/note');

  assert.throws(() => memoryDocumentPath(root, '', entries), /Invalid memory document path/);
  assert.throws(
    () => memoryDocumentPath(root, '/absolute', entries),
    /Invalid memory document path/,
  );
  assert.throws(() => memoryDocumentPath(root, '../outside', entries), /escapes root/);
  assert.throws(() => memoryDocumentPath(root, 'distilled/missing', entries), /does not exist/);

  mkdirSync(join(root, 'host-evals'), { recursive: true });
  writeFileSync(join(root, 'host-evals', 'isolated.md'), 'isolated');
  assert.throws(
    () => memoryDocumentPath(root, 'host-evals/isolated', entries),
    /excluded artifact subtree/,
  );

  // Duplicate candidate entries for one identity are ambiguous unless exactly
  // one is the canonical reference.
  const noteEntry = { path: join(root, 'distilled', 'note.md'), kind: 'file' as const };
  const duplicated = [...managedMemoryEntries(root), noteEntry];
  assert.throws(() => memoryDocumentPath(root, 'distilled/NOTE', duplicated), /ambiguous/);
  assert.equal(
    memoryDocumentPath(root, 'distilled/note', managedMemoryEntries(root)),
    join(root, 'distilled', 'note.md'),
  );

  // A single non-canonical case match is rejected as a non-canonical reference.
  writeFileSync(join(root, 'distilled', 'Case.md'), 'case');
  const caseEntries = managedMemoryEntries(root);
  assert.throws(
    () => memoryDocumentPath(root, 'distilled/case', caseEntries),
    (error: unknown) =>
      error instanceof MemoryPathError && error.code === 'non-canonical-reference',
  );
});

test('resolveMemoryRoot routes global and project scopes through the memory context', () => {
  const root = tempRoot();
  const runtime = harnessRuntime(root);
  assert.equal(resolveMemoryRoot(runtime, 'global'), runtime.memoryHome);
});

test('directory identity snapshots and cleanup retain unknown replacements', () => {
  const root = tempRoot();
  const directory = join(root, 'created');
  mkdirSync(directory);
  const identity = snapshotDirectoryIdentity(directory);
  assert.equal(identity.path, directory);
  assert.throws(() => snapshotDirectoryIdentity(join(root, 'absent')), /ENOENT/);
  const file = join(root, 'file.txt');
  writeFileSync(file, 'file');
  assert.throws(() => snapshotDirectoryIdentity(file), /regular non-symlink directory/);
  symlinkSync(directory, join(root, 'link'));
  assert.throws(
    () => snapshotDirectoryIdentity(join(root, 'link')),
    /regular non-symlink directory/,
  );

  // Exact identity cleanup removes the pristine directory.
  assert.deepEqual(cleanupTrackedDirectories([identity], 'test'), []);
  assert.equal(existsSync(directory), false);

  // A replaced directory is retained and reported.
  const replaced = join(root, 'replaced');
  mkdirSync(replaced);
  const replacedIdentity = snapshotDirectoryIdentity(replaced);
  rmdirSync(replaced);
  mkdirSync(replaced);
  const errors = cleanupTrackedDirectories([replacedIdentity], 'test');
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? '', /was replaced; unknown replacement retained/);
  assert.ok(existsSync(replaced));

  // A symlink replacement is retained as well.
  const linked = join(root, 'linked');
  mkdirSync(linked);
  const linkedIdentity = snapshotDirectoryIdentity(linked);
  rmdirSync(linked);
  symlinkSync(root, linked);
  const linkErrors = cleanupTrackedDirectories([linkedIdentity], 'test');
  assert.match(linkErrors[0] ?? '', /was replaced/);

  // A non-empty directory cannot be removed and is reported.
  const occupied = join(root, 'occupied');
  mkdirSync(occupied);
  const occupiedIdentity = snapshotDirectoryIdentity(occupied);
  writeFileSync(join(occupied, 'child.txt'), 'child');
  const occupiedErrors = cleanupTrackedDirectories([occupiedIdentity], 'test');
  assert.match(occupiedErrors[0] ?? '', /cleanup failed/);

  // Missing directories are skipped silently.
  const missing = join(root, 'missing');
  mkdirSync(missing);
  const missingIdentity = snapshotDirectoryIdentity(missing);
  rmdirSync(missing);
  assert.deepEqual(cleanupTrackedDirectories([missingIdentity], 'test'), []);
});

test('exact file state guards detect drift and restore only known bytes', () => {
  const root = tempRoot();
  const path = join(root, 'file.md');
  writeFileSync(path, 'before\n', { mode: 0o644 });
  const before = { exists: true, content: 'before\n', mode: 0o644 };
  const attempted = { exists: true, content: 'attempted\n', mode: 0o644 };

  assert.doesNotThrow(() => assertExactFileState(path, before, 'Test'));
  writeFileSync(path, 'attempted\n');
  assert.throws(() => assertExactFileState(path, before, 'Test'), /target changed after snapshot/);

  // Restoring the exact attempted bytes succeeds.
  assert.equal(restoreExactFileState(root, path, before, attempted), undefined);
  assert.equal(existsSync(path), true);

  // Unknown content is retained instead of being overwritten.
  writeFileSync(path, 'unknown\n');
  const skipped = restoreExactFileState(root, path, before, attempted);
  assert.match(skipped ?? '', /rollback skipped/);

  // A before-state of absent removes the attempted file.
  writeFileSync(path, 'attempted\n');
  const absentBefore = { exists: false, content: '', mode: 0o644 };
  assert.equal(restoreExactFileState(root, path, absentBefore, attempted), undefined);
  assert.equal(existsSync(path), false);

  // Already-restored targets are a no-op.
  writeFileSync(path, 'before\n');
  assert.equal(restoreExactFileState(root, path, before, attempted), undefined);
});

test('writeValidated rolls back failed multi-entry writes and output reports reason codes', () => {
  const root = tempRoot();
  mkdirSync(join(root, 'distilled'), { recursive: true });
  const good = join(root, 'distilled', 'good.md');
  writeFileSync(good, 'original\n');
  // An invalid second entry fails root validation after both writes landed.
  const bad = join(root, 'distilled', 'bad.md');
  assert.throws(
    () =>
      writeValidated(
        root,
        [
          { path: good, content: 'changed\n' },
          { path: bad, content: 'no frontmatter at all\n' },
        ],
        capturedIo(),
        { rootKind: 'project' },
      ),
    /Memory check failed/,
  );
  assert.equal(existsSync(bad), false);

  const io = capturedIo();
  const created = output(
    {
      version: 1,
      action: 'created',
      kind: 'distilled',
      path: 'distilled/x',
      reference: 'memory:distilled/x',
    },
    true,
    io,
  );
  assert.equal(created.reasonCode, 'created-new-memory');
  assert.equal(JSON.parse(io.logs[0] ?? '').status, 'created');
  const updated = output(
    {
      version: 1,
      action: 'updated',
      kind: 'input',
      path: 'inputs/y',
      reference: 'memory:inputs/y',
    },
    false,
    io,
  );
  assert.equal(updated.reasonCode, 'updated-existing-memory');
  const unchanged = output(
    {
      version: 1,
      action: 'unchanged',
      kind: 'working',
      path: 'working/z',
      reference: 'memory:working/z',
    },
    false,
    io,
  );
  assert.equal(unchanged.reasonCode, 'unchanged-existing-memory');
  assert.match(io.logs.at(-1) ?? '', /unchanged working: working\/z/);
});
