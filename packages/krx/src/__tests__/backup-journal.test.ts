import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { describe, expect, test } from 'vitest';
import { planProjectBackupSync } from '../lib/backup/sync/index.js';
import { readSyncBase } from '../lib/backup/sync/sync-base.js';
import { syncBasePath, syncJournalPath } from '../lib/backup/sync/sync-contract.js';
import {
  readSyncJournal,
  syncJournalFor,
  writeSyncJournal,
} from '../lib/backup/sync/sync-journal.js';
import {
  bindSyncTarget,
  bundleFromStorage,
  seedStorageFinding,
  syncFixture,
} from './helpers/backup-sync.js';

describe('schema 2 journal and base contracts', () => {
  test('journal round-trips and rejects identity drift', () => {
    const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    bindSyncTarget(targetRuntime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({
      runtime: targetRuntime,
      bundleRoot,
      projectRoot: targetRoot,
    });
    const journal = syncJournalFor(proposal, 'pending');
    writeSyncJournal(targetRuntime.stateRoot, journal);
    expect(readSyncJournal(targetRuntime.stateRoot, proposal.proposalId)?.status).toBe('pending');
    const path = syncJournalPath(targetRuntime.stateRoot, proposal.proposalId);
    const tampered = { ...journal, proposalId: `sha256:${'f'.repeat(64)}` };
    writeFileSync(path, `${JSON.stringify(tampered, null, 2)}\n`);
    expect(() => readSyncJournal(targetRuntime.stateRoot, proposal.proposalId)).toThrow(
      /identity is invalid/,
    );
  });

  test('schema 1 journals and bases fail closed with unsupported-schema', () => {
    const { runtime } = syncFixture();
    const proposalId = `sha256:${'a'.repeat(64)}`;
    const journalPath = syncJournalPath(runtime.stateRoot, proposalId);
    mkdirSync(dirname(journalPath), { recursive: true });
    writeFileSync(
      journalPath,
      `${JSON.stringify({ schemaVersion: 1, proposalId, status: 'complete' }, null, 2)}\n`,
    );
    expect(() => readSyncJournal(runtime.stateRoot, proposalId)).toThrow(UnsupportedSchemaError);
    const projectId = 'prj_00000000-0000-0000-0000-000000000000';
    const basePath = syncBasePath(runtime.stateRoot, 'project', projectId);
    mkdirSync(dirname(basePath), { recursive: true });
    writeFileSync(
      basePath,
      `${JSON.stringify({ schemaVersion: 1, projectRoot: '/x', entries: {} }, null, 2)}\n`,
    );
    expect(() => readSyncBase(runtime.stateRoot, 'project', projectId)).toThrow(
      UnsupportedSchemaError,
    );
    expect(existsSync(basePath)).toBe(true);
  });
});
