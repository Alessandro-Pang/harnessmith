import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { onTestFinished, test } from 'vitest';
import { capturedIo, elementAt, harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { globalStorageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../../cli.js';
import { listProfile } from '../../../../commands/memory/memory-profile.js';
import { StorageFailureError } from '../../storage/storage-errors.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { profileDimensionRegistry } from '../dimension-registry.js';
import {
  forgetProfileEntry,
  profileAutopilotState,
  readProfileEntries,
  readProfileEntry,
  reconcileProfileEntry,
  setProfileAutopilotState,
} from '../profile-store.js';

const now = '2026-11-29T00:00:00.000Z';

function profileTx<T>(
  fixture: ReturnType<typeof globalStorageFixture>,
  operation: (db: Parameters<typeof readProfileEntries>[0], now: string) => T,
): T {
  return withStorageTransaction(fixture.runtime, 'global', ({ db }) => operation(db, now));
}

test('reconcile creates, updates in place and keeps UNIQUE(key) with one current conclusion', () => {
  const fixture = globalStorageFixture();
  const created = profileTx(fixture, (db) =>
    reconcileProfileEntry(
      db,
      {
        key: 'communication.language',
        value: '跨任务默认使用中文回答',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 'chat:2026-11-29',
      },
      now,
    ),
  );
  assert.equal(created.action, 'created');
  const updated = profileTx(fixture, (db) =>
    reconcileProfileEntry(
      db,
      {
        key: 'communication.language',
        value: '跨任务默认使用中文，结论先行',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 'chat:2026-11-30',
      },
      '2026-11-30T00:00:00.000Z',
    ),
  );
  assert.equal(updated.action, 'updated');
  if (updated.action !== 'updated') assert.fail('expected update');
  assert.equal(updated.entry.revision, 2);
  assert.equal(updated.entry.created_at, now);
  assert.ok(updated.entry.parent_content_digest);
  const entries = profileTx(fixture, (db) => readProfileEntries(db));
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.value, '跨任务默认使用中文，结论先行');
  const unchanged = profileTx(fixture, (db) =>
    reconcileProfileEntry(
      db,
      {
        key: 'communication.language',
        value: '跨任务默认使用中文，结论先行',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 'chat:2026-11-30',
      },
      '2026-12-01T00:00:00.000Z',
    ),
  );
  assert.equal(unchanged.action, 'unchanged');
});

test('only explicit/high enters the narrow channel; observed/inferred stay proposals', () => {
  const fixture = globalStorageFixture();
  for (const [evidence, confidence] of [
    ['observed', 'high'],
    ['explicit', 'medium'],
    ['inferred', 'high'],
  ] as const) {
    const result = profileTx(fixture, (db) =>
      reconcileProfileEntry(
        db,
        { key: 'engineering.testing-habit', value: 'x', evidence, confidence, sourceRef: 's' },
        now,
      ),
    );
    assert.equal(result.action, 'blocked');
    if (result.action === 'blocked') assert.equal(result.reasonCode, 'not-explicit-high');
  }
  assert.equal(profileTx(fixture, (db) => readProfileEntries(db)).length, 0);
});

test('capacity is 32 and pause blocks automatic reconcile unless user-directed', () => {
  const fixture = globalStorageFixture();
  profileTx(fixture, (db) => setProfileAutopilotState(db, 'paused'));
  const paused = profileTx(fixture, (db) =>
    reconcileProfileEntry(
      db,
      {
        key: 'communication.language',
        value: '中文',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 's',
      },
      now,
    ),
  );
  assert.equal(paused.action, 'blocked');
  if (paused.action === 'blocked') assert.equal(paused.reasonCode, 'profile-paused');
  const directed = profileTx(fixture, (db) =>
    reconcileProfileEntry(
      db,
      {
        key: 'communication.language',
        value: '中文',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 's',
        userDirected: true,
      },
      now,
    ),
  );
  assert.equal(directed.action, 'created');
  profileTx(fixture, (db) => setProfileAutopilotState(db, 'enabled'));
  assert.equal(
    profileTx(fixture, (db) => profileAutopilotState(db)),
    'enabled',
  );

  // Fill to capacity using distinct registered keys is impossible (registry is
  // small), so capacity is verified through the store guard with synthetic keys
  // inserted directly under the same UNIQUE(key) contract.
  profileTx(fixture, (db) => {
    const insert = db.prepare(
      `INSERT INTO profile_entries (key, value, evidence, confidence, source_ref, created_at, updated_at, content_digest, revision)
       VALUES (?, 'v', 'explicit', 'high', 's', ?, ?, ?, 1)`,
    );
    for (let index = 0; index < 31; index += 1) {
      insert.run(`personal.synthetic-${index}`, now, now, `sha256:${'00'.repeat(32)}`);
    }
  });
  const full = profileTx(fixture, (db) =>
    reconcileProfileEntry(
      db,
      {
        key: 'engineering.library-preference',
        value: 'HTTP 用 got',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 's',
      },
      now,
    ),
  );
  assert.equal(full.action, 'blocked');
  if (full.action === 'blocked') assert.equal(full.reasonCode, 'capacity-blocked');
  // Existing keys still reconcile in place at capacity.
  const inPlace = profileTx(fixture, (db) =>
    reconcileProfileEntry(
      db,
      {
        key: 'communication.language',
        value: '中文，表格化',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 's2',
      },
      now,
    ),
  );
  assert.equal(inPlace.action, 'updated');
});

test('CAS conflict keeps the current entry instead of silent timestamp overwrite', () => {
  const fixture = globalStorageFixture();
  profileTx(fixture, (db) =>
    reconcileProfileEntry(
      db,
      {
        key: 'communication.language',
        value: '中文',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 's',
      },
      now,
    ),
  );
  const conflict = profileTx(fixture, (db) =>
    reconcileProfileEntry(
      db,
      {
        key: 'communication.language',
        value: 'English',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 's2',
        expectedDigest: `sha256:${'ff'.repeat(32)}`,
      },
      now,
    ),
  );
  assert.equal(conflict.action, 'conflict');
  const current = profileTx(fixture, (db) => readProfileEntry(db, 'communication.language'));
  assert.equal(current?.value, '中文');
});

test('forget removes the entry and the derived profile Core route; no profile.md exists', () => {
  const fixture = globalStorageFixture();
  profileTx(fixture, (db) =>
    reconcileProfileEntry(
      db,
      {
        key: 'engineering.library-preference',
        value: 'HTTP 请求优先使用 got',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 's',
      },
      now,
    ),
  );
  const coreBefore = profileTx(
    fixture,
    (db) => db.prepare('SELECT reference FROM core_entries').all() as Array<{ reference: string }>,
  );
  assert.ok(coreBefore.some((entry) => entry.reference === 'memory:profile'));
  assert.equal(
    profileTx(fixture, (db) => forgetProfileEntry(db, 'engineering.library-preference', now)),
    true,
  );
  assert.equal(
    profileTx(fixture, (db) => forgetProfileEntry(db, 'engineering.library-preference', now)),
    false,
  );
  const coreAfter = profileTx(
    fixture,
    (db) => db.prepare('SELECT reference FROM core_entries').all() as Array<{ reference: string }>,
  );
  assert.equal(coreAfter.length, 0);
  assert.equal(existsSync(join(fixture.globalRoot, 'profile.md')), false);
});

test('unregistered dimensions are rejected; registry covers all five families', () => {
  const fixture = globalStorageFixture();
  assert.throws(
    () =>
      profileTx(fixture, (db) =>
        reconcileProfileEntry(
          db,
          {
            key: 'project.test-constraint',
            value: '本仓约束',
            evidence: 'explicit',
            confidence: 'high',
            sourceRef: 's',
          },
          now,
        ),
      ),
    /not a registered stable dimension/,
  );
  const families = new Set(profileDimensionRegistry.map((dimension) => dimension.family));
  assert.deepEqual([...families].sort(), [
    'communication',
    'engineering',
    'identity',
    'interests',
    'personal',
  ]);
});

test('profile-list is a read-only SQLite projection and supports uninitialized hosts', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-profile-list-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const emptyIo = capturedIo();
  assert.equal(runCli(['memory', 'profile-list', '--json'], { runtime, io: emptyIo }), 0);
  assert.equal(JSON.parse(elementAt(emptyIo.logs, 0)).state, 'uninitialized');
  // Only an absent root is uninitialized; the read creates nothing.
  assert.equal(existsSync(runtime.memoryHome), false);

  assert.equal(
    runCli(
      [
        'memory',
        'reconcile-profile',
        '--key',
        'communication.language',
        '--conclusion',
        '跨任务默认使用中文回答',
        '--evidence',
        'explicit',
        '--confidence',
        'high',
      ],
      { runtime, io: capturedIo() },
    ),
    0,
  );
  const before = readFileSync(join(runtime.memoryHome, 'metadata.sqlite'));
  const listIo = capturedIo();
  assert.equal(runCli(['memory', 'profile-list', '--json'], { runtime, io: listIo }), 0);
  const report = JSON.parse(elementAt(listIo.logs, 0));
  assert.equal(report.state, 'ready');
  assert.equal(report.entries.length, 1);
  assert.equal(report.entries[0].key, 'communication.language');
  assert.deepEqual(readFileSync(join(runtime.memoryHome, 'metadata.sqlite')), before);
  assert.equal(existsSync(join(runtime.memoryHome, 'profile.md')), false);
});

test('profile-list rejects legacy and occupied global roots fail-closed with zero side effects', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-profile-list-negative-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);

  // Legacy Markdown root: unified unsupported-schema contract, never a silent
  // uninitialized report and never a frontmatter read.
  mkdirSync(runtime.memoryHome, { recursive: true });
  const legacyProfile = join(runtime.memoryHome, 'profile.md');
  writeFileSync(legacyProfile, '---\ntype: user-profile\n---\n\n# Old profile\n');
  writeFileSync(join(runtime.memoryHome, 'core.md'), '# old core\n');
  const legacyBefore = readFileSync(legacyProfile, 'utf8');
  let caught: unknown;
  try {
    listProfile(runtime, { json: true }, capturedIo());
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof UnsupportedSchemaError);
  assert.equal((caught as UnsupportedSchemaError).artifact, 'Memory root layout');
  assert.equal((caught as UnsupportedSchemaError).foundVersion, 'legacy-markdown');
  assert.equal((caught as UnsupportedSchemaError).expectedVersion, 2);
  assert.equal(readFileSync(legacyProfile, 'utf8'), legacyBefore);
  assert.deepEqual(readdirSync(runtime.memoryHome).sort(), ['core.md', 'profile.md']);

  // Occupied layout: a storage failure, not an empty profile.
  rmSync(join(runtime.memoryHome, 'core.md'));
  rmSync(legacyProfile);
  writeFileSync(join(runtime.memoryHome, 'unmanaged.txt'), 'occupied');
  assert.throws(
    () => listProfile(runtime, { json: true }, capturedIo()),
    (error: unknown) => error instanceof StorageFailureError && error.code === 'layout-occupied',
  );
  assert.deepEqual(readdirSync(runtime.memoryHome), ['unmanaged.txt']);
  assert.equal(existsSync(join(runtime.memoryHome, 'metadata.sqlite')), false);
});

test('profile CLI commands operate on SQLite only', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-profile-cli-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const io = capturedIo();
  assert.equal(
    runCli(
      [
        'memory',
        'reconcile-profile',
        '--key',
        'communication.language',
        '--conclusion',
        '跨任务默认使用中文回答',
        '--evidence',
        'explicit',
        '--confidence',
        'high',
        '--json',
      ],
      { runtime, io },
    ),
    0,
  );
  const created = JSON.parse(elementAt(io.logs, 0));
  assert.equal(created.action, 'created');
  assert.equal(created.reference, 'memory:profile');
  assert.equal(existsSync(join(runtime.memoryHome, 'profile.md')), false);
  assert.equal(existsSync(join(runtime.memoryHome, 'metadata.sqlite')), true);

  const pauseIo = capturedIo();
  assert.equal(
    runCli(['memory', 'profile-autopilot', 'pause', '--json'], { runtime, io: pauseIo }),
    0,
  );
  const pausedIo = capturedIo();
  assert.throws(
    () =>
      runCli(
        [
          'memory',
          'reconcile-profile',
          '--key',
          'communication.detail-level',
          '--conclusion',
          '简洁',
          '--evidence',
          'explicit',
          '--confidence',
          'high',
        ],
        { runtime, io: pausedIo },
      ),
    /paused/,
  );
  const forgetIo = capturedIo();
  assert.equal(
    runCli(['memory', 'forget-profile', '--key', 'communication.language', '--json'], {
      runtime,
      io: forgetIo,
    }),
    0,
  );
  assert.equal(JSON.parse(elementAt(forgetIo.logs, 0)).action, 'updated');
});
