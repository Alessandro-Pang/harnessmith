import { existsSync, rmSync } from 'node:fs';
import type { Runtime } from '../../../../types.js';
import { readProfileEntry } from '../../../memory/profile/profile-store.js';
import { rebuildCoreProjection } from '../../../memory/storage/core-projection.js';
import type { SqliteConnection } from '../../../memory/storage/driver/contracts.js';
import {
  type MemoryDisclosure,
  parseBodyDocument,
  profileContentDigest,
} from '../../../memory/storage/memory-digest.js';
import type { MemoryNamespace } from '../../../memory/storage/memory-identity.js';
import { withImmediateTransaction } from '../../../memory/storage/storage-db.js';
import { readDocumentRow } from '../../../memory/storage/storage-rows.js';
import {
  type DocumentWriteInput,
  type FaultInjector,
  writeValidatedDocument,
} from '../../../memory/storage/write/write-validated.js';
import { markVerificationUnverified } from '../../../memory/verification/verification-store.js';
import {
  memorySearchCacheKey,
  memorySearchIndexPath,
} from '../../../search/memory/memory-search-contract.js';
import {
  type BackupResourceContent,
  parsePortableMemoryRecord,
  parsePortableProfileRecord,
} from '../../bundle/backup-contract.js';
import type { SyncProposal, SyncResourceProposal } from '../sync-contract.js';
import { triggerSyncTestFault } from '../sync-test-faults.js';

/** Record/profile commit primitives shared by sync and restore apply. */

function stagedResource(
  record: SyncResourceProposal,
  staged: Map<string, string>,
): BackupResourceContent {
  const content = staged.get(record.resourcePath);
  if (content === undefined) throw new Error(`Missing staged content: ${record.resourcePath}`);
  return {
    path: record.resourcePath,
    role: record.kind === 'profile' ? 'profile' : 'durable',
    encoding: 'utf8',
    bytes: Buffer.byteLength(content, 'utf8'),
    sha256: record.resourceSha256,
    content,
  };
}

function recordWriteInput(
  portable: ReturnType<typeof parsePortableMemoryRecord>,
  body: string,
  namespace: MemoryNamespace,
  existing: { revision: number } | undefined,
): DocumentWriteInput {
  return {
    metadata: {
      schemaVersion: 2,
      memoryId: portable.memoryId,
      type: portable.type,
      kind: portable.kind,
      status: portable.status,
      title: portable.title,
      summary: portable.summary,
      namespace: portable.namespace,
      disclosure: portable.disclosure,
      relevance: portable.relevance,
      ...(portable.sourceProject === undefined ? {} : { sourceProject: portable.sourceProject }),
      ...(portable.factClass === undefined ? {} : { factClass: portable.factClass }),
      ...(portable.retention === undefined ? {} : { retention: portable.retention }),
      sourceRefs: portable.sourceRefs,
      createdAt: portable.createdAt,
      updatedAt: portable.updatedAt,
      ...(portable.expiresAt === undefined ? {} : { expiresAt: portable.expiresAt }),
      bodyPath: portable.bodyPath,
      semanticDigest: portable.semanticDigest,
      ...(portable.parentContentDigest === undefined
        ? {}
        : { parentContentDigest: portable.parentContentDigest }),
    },
    body,
    writer: namespace === 'global:shared' ? 'global-shared' : 'project',
    ...(existing ? { expectedRevision: existing.revision } : {}),
  };
}

export function applyRecord(
  root: string,
  db: SqliteConnection,
  record: SyncResourceProposal,
  staged: Map<string, string>,
  now: string,
  fault?: FaultInjector,
): void {
  if (!record.memoryId || !record.namespace || !record.bodyPath) {
    throw new Error(`Sync record is missing identity: ${record.key}`);
  }
  const existing = readDocumentRow(db, record.memoryId);
  if (record.action === 'initial-adoption') {
    if (existing) throw new Error(`Sync adoption target already exists: ${record.key}`);
  } else if (!existing || existing.content_digest !== record.localDigest) {
    throw new Error(`Sync local version drifted before apply: ${record.key}`);
  }
  const portable = parsePortableMemoryRecord(stagedResource(record, staged));
  const bodyContent = staged.get(record.bodyPath);
  if (bodyContent === undefined) throw new Error(`Missing staged body: ${record.bodyPath}`);
  const parsedBody = parseBodyDocument(bodyContent, `Sync body ${record.bodyPath}`);
  if (parsedBody.memoryId !== record.memoryId) {
    throw new Error(`Sync body identity drift: ${record.key}`);
  }
  const outcome = writeValidatedDocument(
    root,
    db,
    recordWriteInput(portable, parsedBody.body, record.namespace, existing),
    { now, ...(fault ? { fault } : {}) },
  );
  if (outcome.status !== 'committed') {
    throw new Error(`Sync record write did not commit: ${record.key} (${outcome.reasonCode})`);
  }
  if (outcome.contentDigest !== record.remoteDigest) {
    throw new Error(`Sync record digest drift after write: ${record.key}`);
  }
}

export function applyProfile(
  db: SqliteConnection,
  record: SyncResourceProposal,
  staged: Map<string, string>,
  now: string,
): void {
  if (!record.profileKey) throw new Error(`Sync profile is missing key: ${record.key}`);
  const existing = readProfileEntry(db, record.profileKey);
  if (record.action === 'initial-adoption') {
    if (existing) throw new Error(`Sync adoption profile already exists: ${record.key}`);
  } else if (!existing || existing.content_digest !== record.localDigest) {
    throw new Error(`Sync local profile drifted before apply: ${record.key}`);
  }
  const portable = parsePortableProfileRecord(stagedResource(record, staged));
  if (profileContentDigest({ ...portable, revision: 0 }) !== record.remoteDigest) {
    throw new Error(`Sync profile digest drift: ${record.key}`);
  }
  const revision = existing ? existing.revision + 1 : 1;
  withImmediateTransaction(db, () => {
    db.prepare(
      `INSERT INTO profile_entries (
        key, value, evidence, confidence, source_ref, created_at, updated_at,
        content_digest, parent_content_digest, revision
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        evidence = excluded.evidence,
        confidence = excluded.confidence,
        source_ref = excluded.source_ref,
        updated_at = excluded.updated_at,
        content_digest = excluded.content_digest,
        parent_content_digest = excluded.parent_content_digest,
        revision = excluded.revision`,
    ).run(
      portable.key,
      portable.value,
      portable.evidence,
      portable.confidence,
      portable.sourceRef,
      existing?.created_at ?? portable.createdAt,
      // The portable updatedAt is part of the contentDigest; persisting the
      // local apply clock would drift the stored row from its own digest and
      // break the next export → inspect round-trip.
      portable.updatedAt,
      portable.contentDigest,
      existing?.content_digest ?? portable.parentContentDigest ?? null,
      revision,
    );
    rebuildCoreProjection(db, now);
  });
}

/** Received records become device-local unverified; derived indexes invalidate. */
export function postApplyInvalidation(
  runtime: Runtime,
  proposal: Pick<SyncProposal, 'scope' | 'projectId'>,
  appliedRecords: readonly SyncResourceProposal[],
): void {
  triggerSyncTestFault('post-apply-invalidation');
  const byNamespace = new Map<MemoryNamespace, string[]>();
  for (const record of appliedRecords) {
    if (record.kind !== 'record' || !record.memoryId || !record.namespace) continue;
    const ids = byNamespace.get(record.namespace) ?? [];
    ids.push(record.memoryId);
    byNamespace.set(record.namespace, ids);
  }
  for (const [namespace, memoryIds] of byNamespace) {
    markVerificationUnverified(runtime.stateRoot, namespace, memoryIds, 'sync-applied');
  }
  const namespaces: MemoryNamespace[] =
    proposal.scope === 'global'
      ? ['global', 'global:shared']
      : proposal.projectId
        ? [`project:${proposal.projectId}`]
        : [];
  // Every disclosure subset has its own derived cache key; invalidate the
  // whole key space so no rebuilt index can retain applied/forgotten content.
  const disclosureSets: MemoryDisclosure[][] = [[]];
  for (const disclosure of ['project', 'shared', 'deny'] as const) {
    for (const existing of [...disclosureSets]) disclosureSets.push([...existing, disclosure]);
  }
  for (const disclosures of disclosureSets) {
    for (const relevancePolicy of ['auto-inject', 'explicit-only'] as const) {
      const cacheKey = memorySearchCacheKey({
        rootKind: proposal.scope === 'global' ? 'global' : 'project',
        namespaces,
        disclosures,
        relevancePolicy,
      });
      const path = memorySearchIndexPath(runtime, cacheKey);
      if (existsSync(path)) rmSync(path);
    }
  }
}
