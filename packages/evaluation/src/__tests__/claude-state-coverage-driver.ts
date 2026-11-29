/**
 * Coverage driver for claude-state: digests, bounded candidate-CLI process
 * runtime, and the independent before/after state reader. Runs only local node
 * subprocesses and temp filesystem; no model/network/git.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClaudeProcessRuntime } from '../adapters/claude/claude-state.js';
import {
  digest as claudeDigest,
  stateDigest as claudeStateDigest,
  createMemoryStateReader as createClaudeStateReader,
} from '../memory/memory-state.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

// --- digests ----------------------------------------------------------------
assert.equal(claudeDigest('abc'), sha256('abc'));
assert.equal(claudeDigest(Buffer.from('abc')), sha256('abc'));
const state = { files: { 'global/b.md': '2'.repeat(64), 'global/a.md': '1'.repeat(64) } };
assert.equal(claudeStateDigest(state), sha256(JSON.stringify(Object.entries(state.files).sort())));
assert.equal(claudeStateDigest({ files: {} }), sha256('[]'));

// --- bounded process runtime ------------------------------------------------
const root = mkdtempSync(join(tmpdir(), 'kyrbis-claude-state-cov-'));
try {
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const { run, checked } = createClaudeProcessRuntime(repo);
  const ok = run(process.execPath, ['-e', 'process.stdout.write("hello")']);
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, 'hello');
  assert.equal(ok.stderr, '');
  assert.equal(ok.error, null);
  const okChecked = checked(process.execPath, ['-e', 'process.stdout.write("ok")']);
  assert.equal(okChecked.status, 0);
  const fail = run(process.execPath, ['-e', 'process.stderr.write("bad");process.exit(3)']);
  assert.equal(fail.status, 3);
  assert.equal(fail.stderr, 'bad');
  assert.throws(
    () => checked(process.execPath, ['-e', 'process.stderr.write("bad");process.exit(3)']),
    /failed: bad/u,
  );
  const missing = run(join(root, 'does-not-exist-binary'), []);
  assert.equal(missing.status, null);
  assert.ok(missing.error);
  assert.throws(() => checked(join(root, 'does-not-exist-binary'), []), /failed/u);
  // explicit cwd/env override
  const cwdRun = run(process.execPath, ['-e', 'process.stdout.write(process.cwd())'], {
    cwd: root,
    env: { PATH: process.env.PATH },
  });
  assert.equal(cwdRun.status, 0);

  // --- state reader ----------------------------------------------------------
  const memory = join(root, 'global-memory', 'memory');
  mkdirSync(memory, { recursive: true });
  writeFileSync(join(memory, 'profile.md'), '- key | conclusion | explicit | high\n');
  writeFileSync(join(memory, 'store.sqlite-wal'), 'wal');
  writeFileSync(join(memory, 'store.sqlite-shm'), 'shm');
  mkdirSync(join(memory, 'lock.lock'));
  const store = join(root, 'central-store');
  mkdirSync(store);
  writeFileSync(join(store, 'input.md'), 'project constraint\n');
  symlinkSync(store, join(repo, '.agent-docs'));
  const reader = createClaudeStateReader({ repo, memory });
  const globalSnapshot = reader.snapshot('global');
  assert.deepEqual(Object.keys(globalSnapshot.files), ['global/profile.md']);
  assert.equal(
    globalSnapshot.files['global/profile.md'],
    sha256('- key | conclusion | explicit | high\n'),
  );
  const projectSnapshot = reader.snapshot('project');
  assert.deepEqual(Object.keys(projectSnapshot.files), ['project/input.md']);
  const semantic = reader.semanticState();
  assert.equal(semantic.global['profile.md'], '- key | conclusion | explicit | high\n');
  assert.equal(semantic.project['input.md'], 'project constraint\n');

  // projectRoot falls back to the link path when .agent-docs is absent
  const bareRepo = join(root, 'bare-repo');
  mkdirSync(bareRepo);
  const bareReader = createClaudeStateReader({ repo: bareRepo, memory });
  assert.deepEqual(bareReader.snapshot('project').files, {});
} finally {
  rmSync(root, { recursive: true, force: true });
}

process.stdout.write('OK claude-state-coverage\n');
