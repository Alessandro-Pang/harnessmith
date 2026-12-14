import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import memoryRecordSchema from '../../../../../../../template/skills/krx-harness/assets/schemas/memory-record.schema.json' with {
  type: 'json',
};
import { compileJsonSchema } from '../../../schema/assert-json-schema.js';
import { assertNoHighConfidenceSecretInValue } from '../../../security/secret-hygiene.js';
import type { SqliteConnection } from '../driver/contracts.js';
import { assertMetadataIdentity, type MemoryDocumentMetadata } from '../memory-digest.js';
import { bodyPathMatchesIdentity, documentBodyPath } from '../memory-identity.js';
import { documentConsistencyIssues } from '../storage-body.js';
import { StorageFailureError } from '../storage-errors.js';
import { assertDisclosurePolicy } from '../storage-query.js';
import {
  type MemoryLinkInput,
  maximumDocumentSourceRefs,
  readDocumentRow,
} from '../storage-rows.js';
import { pendingStorageOperations } from './write-journal.js';

export interface DocumentWriteInput {
  metadata: Omit<MemoryDocumentMetadata, 'contentDigest' | 'revision'>;
  body: string;
  links?: readonly MemoryLinkInput[];
  /**
   * Links on other documents committed in the same transaction (e.g. the
   * reverse supersession link). They are derived relational data: they never
   * change the related document's body or content identity.
   */
  relatedLinks?: ReadonlyArray<{ memoryId: string; links: readonly MemoryLinkInput[] }>;
  /** CAS guard: must equal the current local revision when updating. */
  expectedRevision?: number;
  operationId?: string;
  /** Typed writer identity; self-reported metadata cannot grant disclosure. */
  writer?: 'global-shared' | 'global-personal' | 'project';
  /** Only an explicit user/CI policy command may set `deny`. */
  explicitDenyPolicy?: boolean;
}

export const operationIdPattern = /^op_[a-f0-9]{32}$/;
export const memoryRecordValidator = compileJsonSchema(memoryRecordSchema);

const residueEntryLimit = 256;

/**
 * staging/ and recovery/ may only contain files registered to a journal
 * operation. Unregistered residue (e.g. a crash before journal registration)
 * blocks new writes fail-closed; nothing is silently deleted or adopted.
 */
function assertNoUnregisteredStorageResidue(root: string, db: SqliteConnection): void {
  for (const directory of ['staging', 'recovery']) {
    const path = join(root, directory);
    if (!existsSync(path)) continue;
    const names = readdirSync(path);
    if (names.length > residueEntryLimit) {
      throw new StorageFailureError(
        'recovery-required',
        `Storage ${directory} directory exceeds its ${residueEntryLimit} entry budget`,
      );
    }
    for (const name of names) {
      const relative = `${directory}/${name}`;
      const match = name.match(/^(op_[a-f0-9]{32})\.(?:md|preimage\.md)$/);
      const operationId = match?.[1];
      const operation =
        operationId === undefined
          ? undefined
          : (db
              .prepare(
                'SELECT staging_path, preimage_path FROM storage_operations WHERE operation_id = ? LIMIT 1',
              )
              .get(operationId) as
              | { staging_path: string; preimage_path: string | null }
              | undefined);
      if (
        !operation ||
        (operation.staging_path !== relative && operation.preimage_path !== relative)
      ) {
        throw new StorageFailureError(
          'recovery-required',
          `Unregistered storage residue blocks writes: ${relative}`,
          operationId,
        );
      }
    }
  }
}

export function assertWritePreflight(
  root: string,
  db: SqliteConnection,
  input: DocumentWriteInput,
): {
  existing: ReturnType<typeof readDocumentRow>;
  revision: number;
  parentContentDigest?: string;
} {
  const { metadata } = input;
  assertMetadataIdentity(metadata as MemoryDocumentMetadata);
  if (!bodyPathMatchesIdentity(metadata.bodyPath, metadata.namespace, metadata.memoryId)) {
    throw new StorageFailureError(
      'storage-inconsistent',
      `Non-canonical body path for ${metadata.memoryId}: ${metadata.bodyPath}`,
    );
  }
  if (metadata.bodyPath !== documentBodyPath(metadata.namespace, metadata.memoryId)) {
    throw new StorageFailureError('storage-inconsistent', 'Non-canonical body path');
  }
  assertSafePath(root, join(root, metadata.bodyPath));
  assertDisclosurePolicy(metadata.namespace, metadata.disclosure, input.writer ?? 'project', {
    explicitDenyPolicy: input.explicitDenyPolicy ?? false,
  });
  // Deep scan of the whole portable record, not a field allowlist: relevance paths,
  // workstreams, sessions, sourceProject and factClass are persisted and exported just
  // like the title and body, so a credential in any of them must fail closed.
  assertNoHighConfidenceSecretInValue({ metadata, body: input.body }, 'Memory write');
  if (metadata.sourceRefs.length > maximumDocumentSourceRefs) {
    throw new StorageFailureError(
      'storage-inconsistent',
      `Memory sourceRefs exceed the ${maximumDocumentSourceRefs} ref budget: ${metadata.memoryId}`,
    );
  }
  const pending = pendingStorageOperations(db);
  if (pending.length > 0) {
    throw new StorageFailureError(
      'recovery-required',
      `Memory storage has ${pending.length} unfinished operation(s); run recover first`,
      pending[0]?.operation_id,
    );
  }
  assertNoUnregisteredStorageResidue(root, db);
  const existing = readDocumentRow(db, metadata.memoryId);
  if (input.expectedRevision !== undefined) {
    if (!existing || existing.revision !== input.expectedRevision) {
      throw new StorageFailureError(
        'storage-inconsistent',
        `Memory write conflict: revision mismatch for ${metadata.memoryId}`,
      );
    }
  }
  if (existing) {
    if (existing.namespace !== metadata.namespace || existing.body_path !== metadata.bodyPath) {
      throw new StorageFailureError(
        'storage-inconsistent',
        `Memory write conflict: identity drift for ${metadata.memoryId}`,
      );
    }
    // The current DB row must still match its canonical body; missing,
    // tampered or unreadable content fails closed instead of being overwritten.
    const issues = documentConsistencyIssues(db, root, metadata.memoryId);
    if (issues.length > 0) {
      throw new StorageFailureError(
        'recovery-required',
        `Memory write conflict: existing document failed consistency check: ${issues.join('; ')}`,
      );
    }
  } else if (existsSync(join(root, metadata.bodyPath))) {
    // Orphan content at the canonical path: never silently adopted or replaced.
    throw new StorageFailureError(
      'storage-inconsistent',
      `Orphan memory body blocks create: ${metadata.bodyPath}`,
    );
  }
  return {
    existing,
    revision: existing ? existing.revision + 1 : 1,
    ...(existing ? { parentContentDigest: existing.content_digest } : {}),
  };
}
