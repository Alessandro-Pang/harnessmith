import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { assertRecordsCommitted } from '../../lib/backup/sync/sync-verify.js';
import {
  containsUnsafeDisplayCharacters,
  sanitizeDiagnosticText,
  validatePortableMemoryPaths,
} from '../../lib/memory/core/memory-root-path-rules.js';
import {
  assertHandoffSessionId,
  generatedHandoffSessionId,
} from '../../lib/memory/handoff/handoff-identity.js';
import { readProfileEntry, reconcileProfileEntry } from '../../lib/memory/profile/profile-store.js';
import { storageCheck } from '../../lib/memory/storage/check/storage-check.js';
import {
  documentContentDigest,
  renderBodyDocument,
} from '../../lib/memory/storage/memory-digest.js';
import { assertMemoryId, assertMemoryNamespace } from '../../lib/memory/storage/memory-identity.js';
import { metadataWithSources, readDocumentRow } from '../../lib/memory/storage/storage-rows.js';
import { withStorageTransaction } from '../../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../lib/memory/storage/write/write-validated.js';
import { capturedIo } from '../helpers/harness.js';
import { storageFixture, testDocument } from '../helpers/memory-storage.js';

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'krx-lib-final-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('handoff session identity derives long-base digests and rejects invalid generations', () => {
  assert.equal(generatedHandoffSessionId('base', 1), 'base');
  assert.equal(generatedHandoffSessionId('base', 2), 'base--g2');
  assert.throws(() => generatedHandoffSessionId('base', 0), /Invalid handoff generation/);
  assert.throws(() => generatedHandoffSessionId('base', 1.5), /Invalid handoff generation/);
  assert.throws(() => assertHandoffSessionId('base.md'), /Invalid portable session id/);
  const longBase = 'b'.repeat(100);
  const derived = generatedHandoffSessionId(longBase, 2);
  assert.ok(derived.length <= 100);
  assert.match(derived, /--[a-f0-9]{16}--g2$/);
});

test('portable path validation reports control characters, archive drift and secret paths', () => {
  const root = tempRoot();
  const io = capturedIo();
  const entries = [
    { path: join(root, 'bad\u0001name.md'), kind: 'file' as const },
    { path: join(root, 'distilled', '_archive', 'x.md'), kind: 'file' as const },
    { path: join(root, 'AKIAIOSFODNN7EXAMPLE.md'), kind: 'file' as const },
  ];
  const failures = validatePortableMemoryPaths(root, entries, io);
  assert.ok(failures >= 3);
  assert.match(io.errors.join('\n'), /unsafe control or display-format characters/);
  assert.match(io.errors.join('\n'), /top-level canonical _archive/);
  assert.match(io.errors.join('\n'), /high-confidence secret material/);

  const collision = capturedIo();
  validatePortableMemoryPaths(
    root,
    [
      { path: join(root, 'AKIAIOSFODNN7EXAMPLE.md'), kind: 'file' },
      { path: join(root, 'akiaiosfodnn7example.md'), kind: 'file' },
    ],
    collision,
  );
  assert.match(collision.errors.join('\n'), /collision involving a secret-bearing path/);

  assert.equal(containsUnsafeDisplayCharacters('safe text'), false);
  assert.equal(containsUnsafeDisplayCharacters('bad\u202ename'), true);
  assert.equal(sanitizeDiagnosticText('bad\u0001name'), 'bad\uFFFDname');
});

test('sync replay verification proves committed records and rejects every drift', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  const memoryId = input.metadata.memoryId;
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db }) => {
    const row = readDocumentRow(db, memoryId);
    assert.ok(row);
    const record = {
      key: `record:${fixture.namespace}:${memoryId}`,
      kind: 'record',
      memoryId,
      profileKey: null,
      remoteDigest: row.content_digest,
    };
    assert.doesNotThrow(() => assertRecordsCommitted(db, root, [record as never]));
    assert.throws(
      () =>
        assertRecordsCommitted(db, root, [
          { ...record, remoteDigest: `sha256:${'f'.repeat(64)}` } as never,
        ]),
      /record digest drift/,
    );
    assert.throws(
      () => assertRecordsCommitted(db, root, [{ ...record, memoryId: undefined } as never]),
      /missing memoryId/,
    );
    assert.throws(
      () =>
        assertRecordsCommitted(db, root, [
          { ...record, memoryId: 'mem_ffffffffffffffffffffffffffffffff' } as never,
        ]),
      /record digest drift/,
    );
    assert.throws(
      () =>
        assertRecordsCommitted(db, root, [
          {
            key: 'profile:communication.language',
            kind: 'profile',
            profileKey: 'communication.language',
            remoteDigest: `sha256:${'a'.repeat(64)}`,
          } as never,
        ]),
      /profile digest drift/,
    );
    // A committed profile with a matching digest passes the replay proof.
    reconcileProfileEntry(
      db,
      {
        key: 'communication.language',
        value: 'Always answer in Chinese',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 'test:sync-verify',
      },
      '2026-11-29T00:00:00.000Z',
    );
    const entry = readProfileEntry(db, 'communication.language');
    assert.ok(entry);
    assert.doesNotThrow(() =>
      assertRecordsCommitted(db, root, [
        {
          key: 'profile:communication.language',
          kind: 'profile',
          profileKey: 'communication.language',
          remoteDigest: entry.content_digest,
        } as never,
      ]),
    );
  });

  // A tampered body fails the consistency proof even when the row digest matches.
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db }) => {
    const row = readDocumentRow(db, memoryId);
    assert.ok(row);
    writeFileSync(
      join(root, row.body_path),
      renderBodyDocument(memoryId, '# 结论\n\nTampered.\n'),
      { mode: 0o600 },
    );
    const record = {
      key: `record:${fixture.namespace}:${memoryId}`,
      kind: 'record',
      memoryId,
      profileKey: null,
      remoteDigest: row.content_digest,
    };
    assert.throws(() => assertRecordsCommitted(db, root, [record as never]), /record inconsistent/);
  });
});

test('storage check reports orphan staging, non-canonical content and secret bodies', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  const memoryId = input.metadata.memoryId;

  // Orphan staging and non-canonical content entries are reported.
  writeFileSync(join(fixture.memoryRoot, 'staging', `op_${'0'.repeat(32)}.md`), 'orphan');
  writeFileSync(join(fixture.memoryRoot, 'content', 'stray-file'), 'not a directory');
  mkdirSync(join(fixture.memoryRoot, 'content', 'bogus-namespace'), { recursive: true });
  writeFileSync(
    join(fixture.memoryRoot, 'content', `project-${fixture.projectId}`, 'notes.md'),
    'bad name',
  );
  const report = storageCheck(fixture.memoryRoot);
  assert.equal(report.valid, false);
  assert.ok(report.issues.some((issue) => issue.includes('orphan-staging')));
  assert.ok(report.issues.some((issue) => issue.includes('non-canonical content entry')));
  assert.ok(report.issues.some((issue) => issue.includes('non-canonical namespace directory')));
  assert.ok(report.issues.some((issue) => issue.includes('non-canonical body path')));

  // A consistent body carrying a secret is detected by the secret scan.
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db }) => {
    const row = readDocumentRow(db, memoryId);
    assert.ok(row);
    const secretBody = '# 结论\n\nCredential AKIAIOSFODNN7EXAMPLE leaked.\n';
    writeFileSync(join(root, row.body_path), renderBodyDocument(memoryId, secretBody), {
      mode: 0o600,
    });
    const metadata = metadataWithSources(db, row);
    const digest = documentContentDigest(metadata, secretBody);
    db.prepare('UPDATE memory_documents SET content_digest = ? WHERE memory_id = ?').run(
      digest,
      memoryId,
    );
  });
  const secretReport = storageCheck(fixture.memoryRoot);
  assert.ok(secretReport.issues.some((issue) => issue.includes('secret-detected')));
});

test('memory identity assertions reject invalid namespaces and ids', () => {
  assert.doesNotThrow(() => assertMemoryNamespace('global'));
  assert.doesNotThrow(() => assertMemoryNamespace('global:shared'));
  assert.throws(() => assertMemoryNamespace('bogus'), /Invalid memory namespace/);
  assert.throws(() => assertMemoryNamespace(42), /Invalid memory namespace/);
  assert.throws(() => assertMemoryNamespace('project:not-a-uuid'), /Invalid memory namespace/);
  assert.doesNotThrow(() => assertMemoryId('mem_0123456789abcdef0123456789abcdef'));
  assert.throws(() => assertMemoryId('bad'), /Invalid memoryId/);
});
