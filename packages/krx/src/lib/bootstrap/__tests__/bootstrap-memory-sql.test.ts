import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo } from '../../../__tests__/helpers/harness.js';
import { storageFixture, testDocument } from '../../../__tests__/helpers/memory-storage.js';
import { bootstrapProject } from '../../../commands/bootstrap/bootstrap.js';
import { projectMemorySnapshot } from '../../memory/project/project-memory-snapshot.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../memory/storage/write/write-validated.js';
import { projectSnapshot } from '../../workspace/project-snapshot.js';
import { bootstrapMetadataLimit, readBootstrapMemory } from '../bootstrap-memory.js';
import { recommendedBootstrapReads } from '../bootstrap-recommendations.js';

test('bootstrap reads schema 2 metadata through bounded SQL and the derived Core', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace, { title: 'Active finding' });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, input, { now });
  });
  const snapshot = projectSnapshot(fixture.projectRoot, {
    runtime: fixture.runtime,
    memorySnapshot: projectMemorySnapshot,
  });
  const reasons: string[] = [];
  const read = readBootstrapMemory(fixture.runtime, snapshot, reasons);
  assert.equal(read.state, 'valid');
  assert.equal(read.discoveredMetadata, 1);
  assert.equal(read.metadata.length, 1);
  assert.equal(read.metadata[0]?.path, input.metadata.bodyPath);
  assert.equal(read.metadata[0]?.type, 'finding');
  assert.equal(read.metadata[0]?.title, 'Active finding');
  assert.ok(read.core);
  assert.ok(
    read.core.references.includes(`memory:${input.metadata.bodyPath.replace(/\.md$/, '')}`),
  );
  assert.equal(read.core.budget.status, 'ok');
  // No legacy maintenance scan is performed against the new storage.
  assert.equal(read.maintenance, null);

  const recommendations = recommendedBootstrapReads(snapshot.memory.root, read, reasons, 8);
  assert.equal(recommendations.recommendations.length, 1);
  assert.equal(recommendations.recommendations[0]?.reasonCodes[0], 'core-active');
  assert.equal(recommendations.recommendations[0]?.status, 'active');
});

test('bootstrap reports blocked core entries and fact semantics from SQL metadata', () => {
  const fixture = storageFixture();
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(
      root,
      db,
      testDocument(fixture.namespace, { status: 'blocked', title: 'Blocked finding' }),
      { now },
    );
    writeValidatedDocument(
      root,
      db,
      testDocument(fixture.namespace, { factClass: 'current-state', title: 'Current state' }),
      { now },
    );
  });
  const snapshot = projectSnapshot(fixture.projectRoot, {
    runtime: fixture.runtime,
    memorySnapshot: projectMemorySnapshot,
  });
  const reasons: string[] = [];
  const read = readBootstrapMemory(fixture.runtime, snapshot, reasons);
  assert.equal(read.state, 'valid');
  const current = read.metadata.find((entry) => entry.title === 'Current state');
  assert.equal(current?.factClass, 'current-state');
  assert.equal(current?.classification, 'explicit');
  assert.equal(current?.requiresReverification, true);
  const recommendations = recommendedBootstrapReads(snapshot.memory.root, read, reasons, 8);
  assert.equal(recommendations.recommendations[0]?.reasonCodes[0], 'core-blocked');
});

test('bootstrap caps metadata rows and reports truncation without reading bodies', () => {
  const fixture = storageFixture();
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    for (let index = 0; index < bootstrapMetadataLimit + 2; index += 1) {
      writeValidatedDocument(
        root,
        db,
        testDocument(fixture.namespace, { title: `Note ${index}` }),
        { now },
      );
    }
  });
  const snapshot = projectSnapshot(fixture.projectRoot, {
    runtime: fixture.runtime,
    memorySnapshot: projectMemorySnapshot,
  });
  const reasons: string[] = [];
  const read = readBootstrapMemory(fixture.runtime, snapshot, reasons);
  assert.equal(read.metadata.length, bootstrapMetadataLimit);
  assert.equal(read.discoveredMetadata, bootstrapMetadataLimit + 2);
  assert.ok(reasons.some((reason) => /metadata truncated/i.test(reason)));
  // Bodies are never expanded into the bootstrap report.
  assert.equal(JSON.stringify(read).includes('Fixture conclusion.'), false);
});

test('legacy initialized roots fail closed with unsupported-schema and zero frontmatter reads', () => {
  const fixture = storageFixture();
  // A checkout-local legacy skeleton without a central binding is a conflict:
  // bootstrap classifies it fail-closed and never reads frontmatter bodies.
  const legacyCheckout = join(fixture.root, 'legacy-checkout');
  const legacyRoot = join(legacyCheckout, '.agent-docs');
  mkdirSync(legacyRoot, { recursive: true });
  writeFileSync(join(legacyRoot, 'README.md'), '# legacy\n');
  writeFileSync(
    join(legacyRoot, 'core.md'),
    '---\ntitle: [unterminated\n---\n\nmemory:distilled/old-lesson\n',
  );
  writeFileSync(
    join(legacyRoot, 'old.md'),
    '---\ntitle: Old\nschema-version: 1\n---\n\nLEGACY_BODY_MUST_NOT_LOAD\n',
  );
  const snapshot = projectSnapshot(legacyCheckout, {
    runtime: fixture.runtime,
    memorySnapshot: projectMemorySnapshot,
  });
  const reasons: string[] = [];
  const read = readBootstrapMemory(fixture.runtime, snapshot, reasons);
  assert.equal(read.state, 'invalid');
  assert.deepEqual(read.metadata, []);
  assert.equal(read.core, null);
  assert.equal(read.maintenance, null);
  assert.ok(reasons.some((reason) => /unsupported-schema/.test(reason)));
  assert.equal(JSON.stringify(read).includes('LEGACY_BODY_MUST_NOT_LOAD'), false);
});

test('pending recovery makes bootstrap inconclusive instead of scanning Markdown', () => {
  const fixture = storageFixture();
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, testDocument(fixture.namespace), { now });
    db.prepare(
      `INSERT INTO storage_operations (
        operation_id, phase, memory_id, namespace, body_path, staging_path, preimage_path,
        preimage_existed, content_digest, body_file_digest, expected_revision, created_at, updated_at
      ) VALUES (?, 'prepared', ?, ?, ?, ?, NULL, 0, ?, ?, NULL, ?, ?)`,
    ).run(
      `op_${'a'.repeat(32)}`,
      'mem_0123456789abcdef0123456789abcdef',
      fixture.namespace,
      'content/x/mem_0123456789abcdef0123456789abcdef.md',
      `staging/op_${'a'.repeat(32)}.md`,
      `sha256:${'00'.repeat(32)}`,
      `sha256:${'11'.repeat(32)}`,
      now,
      now,
    );
  });
  const snapshot = projectSnapshot(fixture.projectRoot, {
    runtime: fixture.runtime,
    memorySnapshot: projectMemorySnapshot,
  });
  const reasons: string[] = [];
  const read = readBootstrapMemory(fixture.runtime, snapshot, reasons);
  assert.equal(read.state, 'inconclusive');
  assert.ok(reasons.some((reason) => /recovery-required/.test(reason)));
});

test('bootstrap CLI aggregates the new storage without legacy frontmatter scans', () => {
  const fixture = storageFixture();
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, testDocument(fixture.namespace), { now });
  });
  const report = bootstrapProject(
    fixture.runtime,
    fixture.projectRoot,
    { detail: 'full', json: true },
    capturedIo(),
  );
  assert.equal(report.memory.state, 'valid');
  assert.equal(report.memory.metadata.length, 1);
  assert.ok(report.memory.core);
  assert.ok(
    report.memoryRecommendations.every(({ reference }) => reference.startsWith('memory:content/')),
  );
  // Task v4 ledgers live in the independent central Task store beside the
  // managed Memory root; this fixture has no ledgers, so the bounded central
  // Task read reports an empty ok result.
  assert.equal(report.taskState, 'ok');
  assert.deepEqual(report.taskSummaries, []);
});
