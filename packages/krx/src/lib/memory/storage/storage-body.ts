import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { documentContentDigest, parseBodyDocument } from './memory-digest.js';
import { bodyPathMatchesIdentity, type MemoryNamespace } from './memory-identity.js';
import { assertManagedRegularFile } from './storage-layout.js';
import {
  type DocumentRow,
  metadataWithSourceRefs,
  metadataWithSources,
  readDocumentRow,
} from './storage-rows.js';

export const maximumStorageBodyBytes = 2 * 1024 * 1024;

export function readStorageBody(root: string, bodyPath: string): string {
  const path = join(root, bodyPath);
  assertManagedRegularFile(root, path, 'Memory body');
  return readBoundedRegularFile(path, {
    maxBytes: maximumStorageBodyBytes,
    subject: 'Memory body',
  }).content;
}

/**
 * Pure DB↔body identity/digest verification over an already-read body. The
 * canonical body path, the unique schema 2 frontmatter memoryId and the
 * recomputed contentDigest (shared metadata + source refs + narrative body)
 * must all agree with the DB row. Tampered or corrupt bodies fail closed here;
 * search scan and index refresh share this gate so a drifted body never matches
 * and is never indexed as fresh.
 */
export function documentBodyIssues(
  row: DocumentRow,
  sourceRefs: readonly string[],
  content: string,
): string[] {
  const issues: string[] = [];
  let canonical = false;
  try {
    canonical = bodyPathMatchesIdentity(
      row.body_path,
      row.namespace as MemoryNamespace,
      row.memory_id,
    );
  } catch {
    canonical = false;
  }
  if (!canonical) issues.push(`Non-canonical body path: ${row.body_path}`);
  let parsed: ReturnType<typeof parseBodyDocument>;
  try {
    parsed = parseBodyDocument(content, `Memory body ${row.body_path}`);
  } catch (error) {
    issues.push(`Invalid memory body ${row.body_path}: ${String(error)}`);
    return issues;
  }
  if (parsed.memoryId !== row.memory_id) {
    issues.push(`Body identity mismatch: ${row.body_path}`);
  }
  try {
    const metadata = metadataWithSourceRefs(row, sourceRefs);
    const digest = documentContentDigest(metadata, parsed.body);
    if (digest !== row.content_digest) {
      issues.push(`Body contentDigest mismatch: ${row.body_path}`);
    }
  } catch (error) {
    issues.push(`Invalid memory metadata ${row.memory_id}: ${String(error)}`);
  }
  return issues;
}

/** Scoped DB↔body consistency check used by writeValidated and recover. */
export function documentConsistencyIssues(
  db: Parameters<typeof readDocumentRow>[0],
  root: string,
  memoryId: string,
): string[] {
  const row = readDocumentRow(db, memoryId);
  if (!row) return [`Missing memory_documents row: ${memoryId}`];
  const path = join(root, row.body_path);
  if (!existsSync(path)) {
    return [`Missing memory body: ${row.body_path}`];
  }
  let content: string;
  try {
    content = readStorageBody(root, row.body_path);
  } catch (error) {
    return [`Unreadable memory body ${row.body_path}: ${String(error)}`];
  }
  return documentBodyIssues(row, metadataWithSources(db, row).sourceRefs, content);
}
