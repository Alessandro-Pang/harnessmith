import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import {
  reconcileProfile,
  removeProfileEntry,
} from '../../../../commands/memory/memory-profile.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { readProfileEntries } from '../profile-store.js';

/**
 * Schema 2 profile record safety. The Markdown profile record parser is gone;
 * these negatives prove the old format is rejected without reads or writes and
 * that the SQLite narrow channel keeps its secret/capacity/identity guards.
 */
function fixture(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  return { root, runtime };
}

test('a legacy profile.md root is rejected fail-closed and its bytes stay untouched', () => {
  const { runtime } = fixture('kyrbis-profile-legacy-');
  mkdirSync(runtime.memoryHome, { recursive: true });
  const profile = join(runtime.memoryHome, 'profile.md');
  writeFileSync(
    profile,
    '---\ntitle: Legacy profile\ntype: user-profile\nmemory-kind: distilled\nschema-version: 1\n---\n\n# Current Profile\n',
  );
  const legacy = `${readFileSync(profile, 'utf8').replace(/\n+$/, '')}\n- communication.language | 中文 | explicit | high | 2026-08-25\n`;
  writeFileSync(profile, legacy);

  assert.throws(
    () =>
      reconcileProfile(runtime, {
        key: 'communication.language',
        conclusion: '跨任务默认使用中文回答',
        evidence: 'explicit',
        confidence: 'high',
      }),
    /Unsupported schema|layout/,
  );
  assert.equal(readFileSync(profile, 'utf8'), legacy);
  assert.equal(existsSync(join(runtime.memoryHome, 'metadata.sqlite')), false);
  assert.throws(
    () => removeProfileEntry(runtime, { key: 'communication.language' }),
    /Unsupported schema|layout/,
  );
  assert.equal(readFileSync(profile, 'utf8'), legacy);
});

test('secret material in a profile conclusion is rejected before any write and redacted', () => {
  const { runtime } = fixture('kyrbis-profile-secret-');
  const secret = `ghp_${'S'.repeat(24)}`;
  let thrown = '';
  try {
    reconcileProfile(runtime, {
      key: 'communication.language',
      conclusion: secret,
      evidence: 'explicit',
      confidence: 'high',
    });
  } catch (error) {
    thrown = error instanceof Error ? error.message : String(error);
  }
  assert.match(thrown, /secret material/i);
  assert.doesNotMatch(thrown, new RegExp(secret));
  assert.equal(existsSync(join(runtime.memoryHome, 'metadata.sqlite')), false);
});

test('profile commands never create or read profile.md', () => {
  const { runtime } = fixture('kyrbis-profile-no-markdown-');
  const result = reconcileProfile(
    runtime,
    {
      key: 'communication.language',
      conclusion: '跨任务默认使用中文回答',
      evidence: 'explicit',
      confidence: 'high',
    },
    capturedIo(),
  );
  assert.equal(result.action, 'created');
  assert.equal(existsSync(join(runtime.memoryHome, 'profile.md')), false);
  assert.equal(existsSync(join(runtime.memoryHome, 'core.md')), false);
  const entries = withStorageTransaction(runtime, 'global', ({ db }) => readProfileEntries(db));
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.key, 'communication.language');
});

test('UNIQUE(key) keeps one current conclusion even across repeated reconciles', () => {
  const { runtime } = fixture('kyrbis-profile-unique-');
  for (const conclusion of ['第一版结论', '第二版结论', '第三版结论']) {
    reconcileProfile(
      runtime,
      { key: 'engineering.review-standard', conclusion, evidence: 'explicit', confidence: 'high' },
      capturedIo(),
    );
  }
  const entries = withStorageTransaction(runtime, 'global', ({ db }) => readProfileEntries(db));
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.value, '第三版结论');
  assert.equal(entries[0]?.revision, 3);
});

test('forget only removes the exact key and keeps other entries intact', () => {
  const { runtime } = fixture('kyrbis-profile-forget-exact-');
  reconcileProfile(
    runtime,
    { key: 'communication.language', conclusion: '中文', evidence: 'explicit', confidence: 'high' },
    capturedIo(),
  );
  reconcileProfile(
    runtime,
    {
      key: 'engineering.library-preference',
      conclusion: 'HTTP 用 got',
      evidence: 'explicit',
      confidence: 'high',
    },
    capturedIo(),
  );
  const removed = removeProfileEntry(runtime, { key: 'communication.language' }, capturedIo());
  assert.equal(removed.action, 'updated');
  const entries = withStorageTransaction(runtime, 'global', ({ db }) => readProfileEntries(db));
  assert.deepEqual(
    entries.map((entry) => entry.key),
    ['engineering.library-preference'],
  );
  const again = removeProfileEntry(runtime, { key: 'communication.language' }, capturedIo());
  assert.equal(again.action, 'unchanged');
});
