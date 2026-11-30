import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, elementAt, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { storageFixture, testDocument } from '../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../cli.js';
import { withStorageTransaction } from '../../../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../../lib/memory/storage/write/write-validated.js';
import { readVerificationRecord } from '../../../lib/memory/verification/verification-store.js';

/**
 * Public CLI-level integration for the schema 2 Memory commands (not just the
 * library API): managed search, fail-closed legacy rejection, and the Source
 * verification commands with read-only assessment separated from record writes.
 */
function writeDoc(
  fixture: ReturnType<typeof storageFixture>,
  overrides: Parameters<typeof testDocument>[1] = {},
  body?: string,
): string {
  const input = testDocument(fixture.namespace, overrides, body);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  return input.metadata.memoryId;
}

test('memory search CLI serves the managed schema 2 MemorySearchReport', () => {
  const fixture = storageFixture();
  writeDoc(fixture, { title: 'CLI search' }, '# CLI\n\nclimarker\n');
  const io = capturedIo();
  assert.equal(
    runCli(['memory', 'search', fixture.projectRoot, '--json', 'climarker'], {
      runtime: fixture.runtime,
      io,
    }),
    0,
  );
  const report = JSON.parse(elementAt(io.logs, 0));
  assert.equal(report.version, 1);
  assert.equal(report.query, 'climarker');
  assert.equal(report.matches.length, 1);
  assert.equal(report.matches[0].namespace, fixture.namespace);
  assert.ok(report.matches[0].memoryId);
  assert.equal(report.matches[0].state, 'unverified');
  assert.equal(report.matches[0].requiresReverification, true);
  assert.equal(report.retrieval.requestedMode, 'auto');
  assert.ok(report.retrieval.cacheKey);

  const empty = capturedIo();
  assert.equal(
    runCli(['memory', 'search', fixture.projectRoot, '--json', 'absentmarker'], {
      runtime: fixture.runtime,
      io: empty,
    }),
    1,
  );
  assert.equal(JSON.parse(elementAt(empty.logs, 0)).matches.length, 0);
});

test('memory search CLI fail-closes on legacy and occupied roots', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-public-search-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  mkdirSync(runtime.memoryHome, { recursive: true });
  writeFileSync(join(runtime.memoryHome, 'core.md'), '# legacy core\n');
  assert.throws(
    () => runCli(['memory', 'search', 'global', 'anything'], { runtime, io: capturedIo() }),
    /not a managed schema 2 layout/i,
  );
});

test('memory verify/assess/reanchor/corroborate CLI separate assessment from records', () => {
  const fixture = storageFixture();
  mkdirSync(join(fixture.projectRoot, 'src'), { recursive: true });
  writeFileSync(join(fixture.projectRoot, 'src', 'example.ts'), 'export const x = 1;\n');
  const memoryId = writeDoc(fixture, { sourceRefs: ['src/example.ts'] });
  const { stateRoot } = fixture.runtime;
  const namespace = fixture.namespace;

  // Read-only assessment never writes a record.
  const assessIo = capturedIo();
  assert.equal(
    runCli(['memory', 'assess', fixture.projectRoot, memoryId, '--json'], {
      runtime: fixture.runtime,
      io: assessIo,
    }),
    0,
  );
  const assessment = JSON.parse(elementAt(assessIo.logs, 0));
  assert.equal(assessment.mode, 'assess');
  assert.equal(assessment.state, 'unverified');
  assert.equal(readVerificationRecord(stateRoot, namespace, memoryId), null);

  // verify --dry-run is also read-only.
  const dryIo = capturedIo();
  runCli(['memory', 'verify', fixture.projectRoot, memoryId, '--dry-run', '--json'], {
    runtime: fixture.runtime,
    io: dryIo,
  });
  assert.equal(JSON.parse(elementAt(dryIo.logs, 0)).mode, 'assess');
  assert.equal(readVerificationRecord(stateRoot, namespace, memoryId), null);

  // Explicit verify establishes a fresh device-local record.
  const verifyIo = capturedIo();
  runCli(['memory', 'verify', fixture.projectRoot, memoryId, '--json'], {
    runtime: fixture.runtime,
    io: verifyIo,
  });
  const verified = JSON.parse(elementAt(verifyIo.logs, 0));
  assert.equal(verified.mode, 'verify');
  assert.equal(verified.state, 'fresh');
  assert.equal(verified.record.state, 'fresh');
  assert.ok(readVerificationRecord(stateRoot, namespace, memoryId));

  // External source drift invalidates fresh and emits a review candidate; it
  // never deletes or rewrites the document.
  writeFileSync(join(fixture.projectRoot, 'src', 'example.ts'), 'export const x = 2;\n');
  const driftIo = capturedIo();
  runCli(['memory', 'verify', fixture.projectRoot, memoryId, '--json'], {
    runtime: fixture.runtime,
    io: driftIo,
  });
  const drift = JSON.parse(elementAt(driftIo.logs, 0));
  assert.equal(drift.state, 'stale');
  assert.equal(drift.drift, true);
  assert.equal(drift.candidate.reasonCode, 'source-changed');

  // Manual reanchor returns to fresh against the current source.
  const reanchorIo = capturedIo();
  runCli(['memory', 'reanchor', fixture.projectRoot, memoryId, '--json'], {
    runtime: fixture.runtime,
    io: reanchorIo,
  });
  assert.equal(JSON.parse(elementAt(reanchorIo.logs, 0)).state, 'fresh');

  // Corroboration accumulates independent sources on the existing record.
  const corroborateIo = capturedIo();
  runCli(
    [
      'memory',
      'corroborate',
      fixture.projectRoot,
      memoryId,
      '--source',
      'independent-review',
      '--session',
      'session-1',
      '--json',
    ],
    { runtime: fixture.runtime, io: corroborateIo },
  );
  const corroborated = JSON.parse(elementAt(corroborateIo.logs, 0));
  assert.equal(corroborated.mode, 'corroborate');
  assert.equal(corroborated.independentSources, 1);
  assert.deepEqual(corroborated.record.corroboratedBy, ['independent-review']);
});

test('memory corroborate CLI requires an existing verification record', () => {
  const fixture = storageFixture();
  const memoryId = writeDoc(fixture);
  assert.throws(
    () =>
      runCli(
        [
          'memory',
          'corroborate',
          fixture.projectRoot,
          memoryId,
          '--source',
          'independent-review',
          '--session',
          'session-1',
        ],
        { runtime: fixture.runtime, io: capturedIo() },
      ),
    /existing verification record/i,
  );
});
