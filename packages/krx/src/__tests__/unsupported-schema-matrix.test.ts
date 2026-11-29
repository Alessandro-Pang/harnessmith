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
import { createAdapter } from '../../../cli/src/adapters/adapters.js';
import { validateRecord } from '../../../cli/src/installation/record-validation.js';
import type { InstallRecord } from '../../../cli/src/shared/types.js';
import type { BackupResourceContent } from '../lib/backup/bundle/backup-contract.js';
import {
  parseDeletionControls,
  parsePortableMemoryRecord,
  parsePortableProfileRecord,
} from '../lib/backup/bundle/backup-contract.js';
import { readManifest } from '../lib/backup/bundle/backup-manifest.js';
import { readHandoffTransferBrief } from '../lib/backup/bundle/handoff-transfer.js';
import { readTransferBrief } from '../lib/backup/restore/task-transfer-brief.js';
import { readSyncBase } from '../lib/backup/sync/sync-base.js';
import { syncBasePath, syncJournalPath } from '../lib/backup/sync/sync-contract.js';
import { readSyncJournal } from '../lib/backup/sync/sync-journal.js';
import { parseBodyDocument } from '../lib/memory/storage/memory-digest.js';
import { initializeStorageRoot } from '../lib/memory/storage/storage-layout.js';
import { normalizeTaskRecord } from '../lib/task/task-record.js';
import { harnessRuntime } from './helpers/harness.js';

/**
 * WP1 T01-05 full old-format negative matrix. Every artifact entry point must
 * reject unsupported versions with the exact five-field stable contract and
 * leave the old bytes untouched: zero writes, zero conversion, zero deletion.
 */
function expectUnsupportedSchema(
  run: () => unknown,
  expected: { artifact: string; foundVersion: unknown; expectedVersion: number },
): UnsupportedSchemaError {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof UnsupportedSchemaError, 'expected UnsupportedSchemaError');
  const error = caught as UnsupportedSchemaError;
  assert.equal(error.reasonCode, 'unsupported-schema');
  assert.equal(error.artifact, expected.artifact);
  assert.deepEqual(error.foundVersion, expected.foundVersion);
  assert.equal(error.expectedVersion, expected.expectedVersion);
  assert.ok(typeof error.nextAction === 'string' && error.nextAction.length > 0);
  assert.deepEqual(Object.keys(error.payload()).sort(), [
    'artifact',
    'expectedVersion',
    'foundVersion',
    'nextAction',
    'reasonCode',
  ]);
  assert.doesNotMatch(error.message, /migrat|convert|upgrad|auto.?repair/i);
  return error;
}

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'krx-unsupported-matrix-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** Assert a rejected read leaves the target file and its directory untouched. */
function expectZeroSideEffects(path: string, run: () => unknown): void {
  const before = readFileSync(path, 'utf8');
  const dir = join(path, '..');
  const siblingsBefore = readdirSync(dir).sort();
  try {
    run();
    assert.fail('expected the old artifact to be rejected');
  } catch (error) {
    assert.ok(error instanceof UnsupportedSchemaError);
  }
  assert.equal(readFileSync(path, 'utf8'), before, 'old bytes must stay untouched');
  assert.deepEqual(readdirSync(dir).sort(), siblingsBefore, 'no new files may appear');
}

function resource(
  content: string,
  path = 'records/x/mem_0123456789abcdef0123456789abcdef.json',
): BackupResourceContent {
  return {
    path,
    content,
    role: 'durable',
    encoding: 'utf8',
    bytes: Buffer.byteLength(content),
    sha256: `sha256:${'0'.repeat(64)}`,
  };
}

test('Task ledgers v1/v2/v3 are rejected with the stable contract and no rewrite', () => {
  for (const version of [1, 2, 3]) {
    const root = tempRoot();
    const path = join(root, 'task.json');
    const legacy = { schemaVersion: version, id: 'old-task', objective: 'Old', acceptance: [] };
    writeFileSync(path, `${JSON.stringify(legacy, null, 2)}\n`);
    expectZeroSideEffects(path, () => normalizeTaskRecord(legacy, path));
    expectUnsupportedSchema(() => normalizeTaskRecord(legacy, path), {
      artifact: 'Task ledger',
      foundVersion: version,
      expectedVersion: 4,
    });
  }
});

test('old Markdown Memory bodies and legacy roots are rejected without conversion', () => {
  const legacyBody = '---\nschema-version: 1\nmemory-kind: distilled\n---\n\n# 结论\n\nOld.\n';
  expectUnsupportedSchema(() => parseBodyDocument(legacyBody), {
    artifact: 'Memory body',
    foundVersion: '1',
    expectedVersion: 2,
  });

  const root = tempRoot();
  const legacyRoot = join(root, 'legacy-memory');
  mkdirSync(legacyRoot, { recursive: true });
  writeFileSync(join(legacyRoot, 'core.md'), '# Core\n');
  const before = readdirSync(legacyRoot).sort();
  expectUnsupportedSchema(() => initializeStorageRoot(legacyRoot), {
    artifact: 'Memory root layout',
    foundVersion: 'legacy-markdown',
    expectedVersion: 2,
  });
  assert.deepEqual(
    readdirSync(legacyRoot).sort(),
    before,
    'legacy root is not migrated or deleted',
  );
  assert.equal(existsSync(join(legacyRoot, 'metadata.sqlite')), false);
});

test('portable Memory/profile/deletion records at schema 1 are rejected', () => {
  expectUnsupportedSchema(
    () =>
      parsePortableMemoryRecord(
        resource(
          JSON.stringify({ schemaVersion: 1, memoryId: 'mem_0123456789abcdef0123456789abcdef' }),
        ),
      ),
    { artifact: 'Memory portable record', foundVersion: 1, expectedVersion: 2 },
  );
  expectUnsupportedSchema(
    () =>
      parsePortableProfileRecord(
        resource(
          JSON.stringify({ schemaVersion: 1, key: 'communication.language' }),
          'profiles/communication.language.json',
        ),
      ),
    { artifact: 'Memory portable profile', foundVersion: 1, expectedVersion: 2 },
  );
  expectUnsupportedSchema(
    () =>
      parseDeletionControls(
        resource(
          JSON.stringify({ schemaVersion: 1, kind: 'deletion-controls', controls: [] }),
          'control/deletions.json',
        ),
      ),
    { artifact: 'Backup deletion controls', foundVersion: 1, expectedVersion: 2 },
  );
});

test('a schema 1 backup manifest is rejected without touching the bundle', () => {
  const root = tempRoot();
  const bundleRoot = join(root, 'bundle');
  mkdirSync(bundleRoot, { recursive: true });
  const manifestPath = join(bundleRoot, 'manifest.json');
  writeFileSync(
    manifestPath,
    `${JSON.stringify({ format: 'kyrbis-project-backup', schemaVersion: 1 }, null, 2)}\n`,
  );
  expectZeroSideEffects(manifestPath, () => readManifest(bundleRoot));
});

test('schema 1 sync base and journal are rejected without rewriting state', () => {
  const runtime = harnessRuntime(tempRoot());
  const projectId = 'prj_00000000-0000-0000-0000-000000000000';
  const basePath = syncBasePath(runtime.stateRoot, 'project', projectId);
  mkdirSync(join(basePath, '..'), { recursive: true });
  writeFileSync(basePath, `${JSON.stringify({ schemaVersion: 1, scope: 'project' }, null, 2)}\n`);
  expectZeroSideEffects(basePath, () => readSyncBase(runtime.stateRoot, 'project', projectId));

  const proposalId = `sha256:${'b'.repeat(64)}`;
  const journalPath = syncJournalPath(runtime.stateRoot, proposalId);
  mkdirSync(join(journalPath, '..'), { recursive: true });
  writeFileSync(journalPath, `${JSON.stringify({ schemaVersion: 1, proposalId }, null, 2)}\n`);
  expectZeroSideEffects(journalPath, () => readSyncJournal(runtime.stateRoot, proposalId));
});

test('handoff and task transfer briefs at unsupported versions are rejected', () => {
  expectUnsupportedSchema(
    () =>
      readHandoffTransferBrief(
        resource(JSON.stringify({ format: 'kyrbis-handoff-transfer', schemaVersion: 2 })),
      ),
    { artifact: 'Handoff transfer brief', foundVersion: 2, expectedVersion: 1 },
  );
  expectUnsupportedSchema(
    () =>
      readTransferBrief(
        resource(JSON.stringify({ format: 'kyrbis-task-transfer', schemaVersion: 1 })),
      ),
    { artifact: 'Task transfer brief', foundVersion: 1, expectedVersion: 2 },
  );
});

test('an old install record is rejected with the stable contract and zero writes', () => {
  const root = tempRoot();
  const env = { ...process.env, HOME: root, CODEX_HOME: join(root, 'codex') };
  const adapter = createAdapter('codex', { env });
  const recordPath = adapter.record;
  mkdirSync(join(recordPath, '..'), { recursive: true });
  const oldRecord = {
    schemaVersion: 3,
    adapter: 'codex',
    packageVersion: '0.0.0',
    installedAt: '2026-01-01T00:00:00.000Z',
    outputs: [],
    ignoreFiles: [],
    recordBackup: null,
  };
  writeFileSync(recordPath, `${JSON.stringify(oldRecord, null, 2)}\n`);
  expectZeroSideEffects(recordPath, () =>
    validateRecord(adapter, oldRecord as unknown as InstallRecord),
  );
  expectUnsupportedSchema(() => validateRecord(adapter, oldRecord as unknown as InstallRecord), {
    artifact: 'install-record',
    foundVersion: 3,
    expectedVersion: 4,
  });
});
