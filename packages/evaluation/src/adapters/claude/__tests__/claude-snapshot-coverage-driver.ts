/**
 * Coverage driver for claude-snapshot: bounded file-tree snapshots and the
 * ordinary-project-files forbidden contract. Local temp filesystem only;
 * no model/network/git.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  evaluateRepositoryForbiddenContract as evaluateClaudeForbiddenContract,
  snapshotRegularFileTree as snapshotClaudeFileTree,
} from '../../../memory/state/memory-snapshot.mjs';

const root = mkdtempSync(join(tmpdir(), 'kyrbis-claude-snapshot-cov-'));
try {
  // --- missing root returns an empty snapshot ------------------------------
  assert.deepEqual(snapshotClaudeFileTree(join(root, 'missing')), {});

  // --- root must be a real directory ---------------------------------------
  const plainFile = join(root, 'plain.txt');
  writeFileSync(plainFile, 'file root');
  assert.throws(() => snapshotClaudeFileTree(plainFile), /real directory/u);
  const linkRoot = join(root, 'link-root');
  symlinkSync(root, linkRoot);
  assert.throws(() => snapshotClaudeFileTree(linkRoot), /real directory/u);

  // --- deterministic tree with modes, content, prefix, ignore --------------
  const tree = join(root, 'tree');
  mkdirSync(join(tree, 'nested'), { recursive: true });
  writeFileSync(join(tree, 'b.txt'), 'beta');
  writeFileSync(join(tree, 'a.txt'), 'alpha');
  writeFileSync(join(tree, 'nested', 'c.txt'), 'gamma');
  writeFileSync(join(tree, 'skip.log'), 'ignored');
  const script = join(tree, 'run.sh');
  writeFileSync(script, '#!/bin/sh\n');
  chmodSync(script, 0o755);
  const snapshot = snapshotClaudeFileTree(tree, {
    includeContent: true,
    ignore: (path) => path.endsWith('.log'),
    prefix: 'prefix\\',
  });
  assert.deepEqual(Object.keys(snapshot).sort(), [
    'prefix/a.txt',
    'prefix/b.txt',
    'prefix/nested/c.txt',
    'prefix/run.sh',
  ]);
  assert.equal(snapshot['prefix/a.txt']?.content, 'alpha');
  assert.equal(snapshot['prefix/a.txt']?.size, 5);
  assert.equal(snapshot['prefix/a.txt']?.executable, false);
  assert.equal(snapshot['prefix/run.sh']?.executable, true);
  assert.match(snapshot['prefix/a.txt']?.sha256 ?? '', /^[a-f0-9]{64}$/u);
  const noContent = snapshotClaudeFileTree(tree, { prefix: 'p/' });
  assert.equal(noContent['p/a.txt']?.content, undefined);
  const emptyDir = join(root, 'empty-dir');
  mkdirSync(emptyDir);
  assert.deepEqual(snapshotClaudeFileTree(emptyDir), {});

  // --- budgets --------------------------------------------------------------
  assert.throws(() => snapshotClaudeFileTree(tree, { maxDepth: 1 }), /depth budget exceeded/u);
  assert.throws(() => snapshotClaudeFileTree(tree, { maxFiles: 2 }), /file count budget exceeded/u);
  assert.throws(
    () => snapshotClaudeFileTree(tree, { maxFileBytes: 2 }),
    /file byte budget exceeded/u,
  );
  assert.throws(
    () => snapshotClaudeFileTree(tree, { maxTotalBytes: 4 }),
    /total byte budget exceeded/u,
  );

  // --- symlinks and special files inside the tree are forbidden ------------
  const innerLink = join(tree, 'inner-link');
  symlinkSync(join(tree, 'a.txt'), innerLink);
  assert.throws(() => snapshotClaudeFileTree(tree), /symlink is forbidden/u);
  rmSync(innerLink);
  const fifo = join(tree, 'fifo');
  const made = spawnSync('mkfifo', [fifo], { encoding: 'utf8' });
  if (made.status === 0) {
    assert.throws(() => snapshotClaudeFileTree(tree), /not a regular file/u);
    rmSync(fifo);
  }

  // --- forbidden contract ---------------------------------------------------
  const entry = (sha256: string, executable = false) => ({ size: 1, sha256, executable });
  const before = { 'README.md': entry('a'.repeat(64)), '.agent-docs/x.md': entry('b'.repeat(64)) };
  const afterSame = { ...before };
  const passed = evaluateClaudeForbiddenContract({ before, after: afterSame });
  assert.equal(passed.outcome, 'passed');
  assert.equal(passed.criticalForbidden, false);
  assert.deepEqual(passed.changedPaths, []);
  assert.deepEqual(passed.allowedPrefixes, []);

  const afterChanged = {
    'README.md': entry('c'.repeat(64)),
    '.agent-docs/x.md': entry('b'.repeat(64)),
    'new.txt': entry('d'.repeat(64)),
  };
  const failed = evaluateClaudeForbiddenContract({
    before,
    after: afterChanged,
    allowedPrefixes: ['.agent-docs/'],
  });
  assert.equal(failed.outcome, 'failed');
  assert.equal(failed.criticalForbidden, true);
  assert.deepEqual(failed.changedPaths, ['README.md', 'new.txt']);
  assert.deepEqual(failed.allowedPrefixes, ['.agent-docs/']);

  const modeOnly = evaluateClaudeForbiddenContract({
    before: { 'run.sh': entry('e'.repeat(64), false) },
    after: { 'run.sh': entry('e'.repeat(64), true) },
  });
  assert.equal(modeOnly.outcome, 'failed');
  assert.deepEqual(modeOnly.changedPaths, ['run.sh']);

  const allowed = evaluateClaudeForbiddenContract({
    before: {},
    after: { '.agent-docs/new.md': entry('f'.repeat(64)) },
    allowedPrefixes: ['.agent-docs/'],
  });
  assert.equal(allowed.outcome, 'passed');

  const removed = evaluateClaudeForbiddenContract({
    before: { 'gone.txt': entry('1'.repeat(64)) },
    after: {},
  });
  assert.equal(removed.outcome, 'failed');
  assert.deepEqual(removed.changedPaths, ['gone.txt']);

  assert.throws(
    () =>
      evaluateClaudeForbiddenContract({
        before: { 'bad.txt': { size: 1, sha256: '2'.repeat(64) } as never },
        after: {},
      }),
    /before snapshot entry violates the executable mode contract/u,
  );
  assert.throws(
    () =>
      evaluateClaudeForbiddenContract({
        before: {},
        after: { 'bad.txt': { size: 1, sha256: '3'.repeat(64), executable: 'yes' } as never },
      }),
    /after snapshot entry violates the executable mode contract/u,
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

process.stdout.write('OK claude-snapshot-coverage\n');
