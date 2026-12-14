import { existsSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import type { Runtime } from '../../../types.js';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { backupRegistryRoot } from '../../memory/project/project-registry-files.js';
import { rebuildCoreProjection } from '../../memory/storage/core-projection.js';
import type { SqliteConnection } from '../../memory/storage/driver/contracts.js';
import { bodySemanticDigest, emptyRelevance } from '../../memory/storage/memory-digest.js';
import { documentBodyPath, type MemoryNamespace } from '../../memory/storage/memory-identity.js';
import { withImmediateTransaction } from '../../memory/storage/storage-db.js';
import { fsyncDirectory } from '../../memory/storage/storage-layout.js';
import { metadataWithSources, readDocumentRow } from '../../memory/storage/storage-rows.js';
import {
  newOperationId,
  writeValidatedDocument,
} from '../../memory/storage/write/write-validated.js';
import { verificationRecordPath } from '../../memory/verification/verification-store.js';
import type { DeletionControlEntry } from '../bundle/backup-contract.js';
import { readSyncBase, withSyncBaseLock, writeSyncBase } from '../sync/sync-base.js';
import { controlIdFor } from '../sync/sync-controls.js';
import type { ForgetPlan } from './forget-plan.js';
import { removeProvenScrubbedBody } from './forget-residue.js';

/**
 * Scrub sensitive content through the public writeValidated path (crash-safe),
 * then remove the scrubbed row/body and keep an authorized tombstone.
 */
export function scrubRecord(
  root: string,
  db: SqliteConnection,
  memoryId: string,
  now: string,
): void {
  const row = readDocumentRow(db, memoryId);
  if (!row) return;
  if (row.title === '[forgotten]' && row.summary === '' && row.status === 'archived') {
    return; // already scrubbed by a previous attempt
  }
  const metadata = metadataWithSources(db, row);
  const {
    contentDigest: _digest,
    revision: _revision,
    sourceProject: _sourceProject,
    factClass: _factClass,
    retention: _retention,
    expiresAt: _expiresAt,
    ...shared
  } = metadata;
  const outcome = writeValidatedDocument(
    root,
    db,
    {
      metadata: {
        ...shared,
        status: 'archived',
        title: '[forgotten]',
        summary: '',
        sourceRefs: [],
        relevance: emptyRelevance(),
        semanticDigest: bodySemanticDigest(metadata.kind, ''),
        updatedAt: now,
      },
      body: '',
      expectedRevision: row.revision,
    },
    { now },
  );
  if (outcome.status !== 'committed') {
    throw new Error(`Forget scrub did not commit: ${memoryId} (${outcome.reasonCode})`);
  }
}

export function deleteRecord(
  root: string,
  db: SqliteConnection,
  runtime: Runtime,
  memoryId: string,
  namespace: MemoryNamespace,
  originalDigest: string,
  parentDigest: string | null,
  typedIdentity: DeletionControlEntry['typedIdentity'],
  controlDigest: string,
  proposalId: string,
  now: string,
): void {
  const row = readDocumentRow(db, memoryId);
  if (row) {
    const bodyPath = row.body_path;
    // Tombstone + row removal + Core rebuild commit in one SQLite transaction.
    withImmediateTransaction(db, () => {
      db.prepare(
        `INSERT INTO deletion_controls (
          control_id, namespace, memory_id, typed_identity, parent_content_digest,
          content_digest, deleted_at, proposal_id, control_digest
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(namespace, memory_id) DO UPDATE SET
          control_id = excluded.control_id,
          typed_identity = excluded.typed_identity,
          parent_content_digest = excluded.parent_content_digest,
          content_digest = excluded.content_digest,
          deleted_at = excluded.deleted_at,
          proposal_id = excluded.proposal_id,
          control_digest = excluded.control_digest`,
      ).run(
        controlIdFor({
          namespace,
          memoryId,
          contentDigest: originalDigest,
        }),
        namespace,
        memoryId,
        JSON.stringify(typedIdentity),
        parentDigest,
        originalDigest,
        now,
        proposalId,
        controlDigest,
      );
      db.prepare('DELETE FROM memory_documents WHERE memory_id = ?').run(memoryId);
      rebuildCoreProjection(db, now);
    });
    // The body is already scrubbed empty; remove it through staging discipline.
    const bodyAbs = join(root, bodyPath);
    if (existsSync(bodyAbs)) {
      const operationId = newOperationId();
      const stagingAbs = join(root, 'staging', `${operationId}.md`);
      // The recorded body path comes from the database: contain it before a
      // destructive rename so a tampered row can never move a file out of the root.
      assertSafePath(root, bodyAbs);
      assertSafePath(root, stagingAbs);
      renameSync(bodyAbs, stagingAbs);
      fsyncDirectory(dirname(bodyAbs));
      rmSync(stagingAbs);
      fsyncDirectory(join(root, 'staging'));
    }
  }
  const verificationPath = verificationRecordPath(runtime.stateRoot, namespace, memoryId);
  if (existsSync(verificationPath)) rmSync(verificationPath);
}

/**
 * Finish residue cleanup for a target whose deletion is already proven by a
 * matching authorized tombstone during crash replay. The row is gone, so the
 * canonical body path is derived from the identity; a surviving body is removed
 * only after its exact bytes are proven to be the authorized scrubbed preimage,
 * and the verification record / derived Core entry are cleaned within the same
 * authorized identity. This never touches a different identity or expands the
 * target set, and a new/drifted/linked body fails closed with the scene intact.
 */
export function cleanProvenDeletedResidue(
  root: string,
  db: SqliteConnection,
  runtime: Runtime,
  namespace: MemoryNamespace,
  memoryId: string,
  now: string,
): void {
  const bodyAbs = join(root, documentBodyPath(namespace, memoryId));
  if (existsSync(bodyAbs)) {
    removeProvenScrubbedBody(root, bodyAbs, memoryId);
  }
  const verificationPath = verificationRecordPath(runtime.stateRoot, namespace, memoryId);
  if (existsSync(verificationPath)) rmSync(verificationPath);
  const core = db
    .prepare('SELECT COUNT(*) AS total FROM core_entries WHERE memory_id = ?')
    .get(memoryId) as { total: number };
  if (core.total > 0) rebuildCoreProjection(db, now);
}

export function cleanSyncBase(
  runtime: Runtime,
  plan: ForgetPlan,
  forgottenKeys: readonly string[],
): void {
  withSyncBaseLock(runtime.stateRoot, plan.scope, plan.projectId ?? undefined, () => {
    const base = readSyncBase(runtime.stateRoot, plan.scope, plan.projectId ?? undefined);
    if (!base) return;
    const keys = new Set(forgottenKeys);
    const strip = (entries: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(entries).filter(([key]) => !keys.has(key)));
    writeSyncBase(runtime.stateRoot, {
      ...base,
      published: base.published
        ? {
            ...base.published,
            entries: strip(base.published.entries) as typeof base.published.entries,
          }
        : null,
      applied: base.applied
        ? { ...base.applied, entries: strip(base.applied.entries) as typeof base.applied.entries }
        : null,
      updatedAt: new Date().toISOString(),
    });
  });
}

/**
 * Remove every rebuildable copy that carried a forgotten identity: completed,
 * pending, conflict and validation-failed sync staging plus content-detected
 * fetch caches. A staging copy still needed by an in-flight recovery blocks
 * with recovery-required instead of being deleted.
 */
export function cleanRebuildableCopies(runtime: Runtime, plan: ForgetPlan): void {
  for (const bundle of plan.artifacts.bundles) {
    if (bundle.startsWith('sync-staging:')) {
      const dir = bundle.slice('sync-staging:'.length);
      if (dir.includes('unreadable')) continue;
      const stagingDir = join(backupRegistryRoot(runtime.stateRoot), 'sync', 'staging', dir);
      const journalPath = join(
        backupRegistryRoot(runtime.stateRoot),
        'sync',
        'journal',
        `${dir}.json`,
      );
      if (existsSync(journalPath)) {
        let status: string | undefined;
        try {
          status = (
            JSON.parse(
              readBoundedRegularFile(journalPath, {
                maxBytes: 256 * 1024,
                subject: 'Forget staging journal',
              }).content,
            ) as { status?: string }
          ).status;
        } catch {
          throw new Error(`Forget cannot verify the staging journal; recovery-required: ${dir}`);
        }
        if (
          status === 'controls-applied' ||
          status === 'records-committed' ||
          status === 'rollback-incomplete'
        ) {
          throw new Error(
            `Forget staging copy is required for an in-flight recovery; recovery-required: ${dir}`,
          );
        }
      }
      if (existsSync(stagingDir)) rmSync(stagingDir, { recursive: true, force: true });
      continue;
    }
    if (bundle.startsWith('git-fetch-cache:')) {
      const entry = bundle.slice('git-fetch-cache:'.length);
      if (entry.includes('unreadable')) continue;
      const cacheRoot = join(backupRegistryRoot(runtime.stateRoot), 'fetches', entry);
      if (existsSync(cacheRoot)) rmSync(cacheRoot, { recursive: true, force: true });
    }
  }
}
