import { join } from 'node:path';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import memoryRecordSchema from '../../../../../../../template/skills/krx-harness/assets/schemas/memory-record.schema.json' with {
  type: 'json',
};
import { compileJsonSchema } from '../../../schema/assert-json-schema.js';
import { assertNoHighConfidenceSecret } from '../../../security/secret-hygiene.js';
import type { SqliteConnection } from '../driver/contracts.js';
import { assertMetadataIdentity, type MemoryDocumentMetadata } from '../memory-digest.js';
import { bodyPathMatchesIdentity, documentBodyPath } from '../memory-identity.js';
import { StorageFailureError } from '../storage-errors.js';
import { assertDisclosurePolicy } from '../storage-query.js';
import { type MemoryLinkInput, readDocumentRow } from '../storage-rows.js';
import { pendingStorageOperations } from './write-journal.js';

export interface DocumentWriteInput {
  metadata: Omit<MemoryDocumentMetadata, 'contentDigest' | 'revision'>;
  body: string;
  links?: readonly MemoryLinkInput[];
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
  assertNoHighConfidenceSecret(
    [metadata.title, metadata.summary, input.body, ...metadata.sourceRefs],
    'Memory write',
  );
  const pending = pendingStorageOperations(db);
  if (pending.length > 0) {
    throw new StorageFailureError(
      'recovery-required',
      `Memory storage has ${pending.length} unfinished operation(s); run recover first`,
      pending[0]?.operation_id,
    );
  }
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
  }
  return {
    existing,
    revision: existing ? existing.revision + 1 : 1,
    ...(existing ? { parentContentDigest: existing.content_digest } : {}),
  };
}
