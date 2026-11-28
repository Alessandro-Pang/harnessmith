import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import type { Io } from '../../../types.js';
import { parseFrontmatterDocument } from '../../contract/frontmatter.js';
import { markdownFiles, maximumMemoryDocumentBytes } from '../../memory/core/memory-path.js';
import { validateMemoryDocument } from '../../memory/core/memory-validation.js';
import { findingSection } from '../../memory/finding/memory-finding.js';
import { normalizedInputContent, typedContentDigest } from '../../memory/input/memory-input.js';
import { assertNoHighConfidenceSecret } from '../../security/secret-hygiene.js';
import type { BackupResourceContent } from '../bundle/backup-contract.js';
import { type SyncIdentity, sha256Bytes, validSyncDigest } from './sync-contract.js';

export type DurableInspection =
  | { ok: true; identity: SyncIdentity }
  | { ok: false; reasons: string[] };

function sinkIo(errors: string[]): Io {
  return {
    log: String,
    error: (message: unknown = '') => {
      errors.push(String(message));
    },
  };
}

function conclusionDigestProblems(
  metadata: Map<string, unknown>,
  body: string,
  field: 'finding-digest' | 'experience-digest',
): string[] {
  const problems: string[] = [];
  const digest = metadata.get(field);
  const kind = metadata.get(field === 'finding-digest' ? 'finding-kind' : 'experience-kind');
  const conclusion = findingSection(body, '结论');
  if (!validSyncDigest(digest)) problems.push(`Missing or invalid ${field}`);
  else if (typeof kind === 'string' && conclusion) {
    const expected = `sha256:${typedContentDigest(kind, normalizedInputContent(conclusion))}`;
    if (digest !== expected) problems.push(`${field} does not match its conclusion`);
  }
  return problems;
}

function typedIdentity(
  metadata: Map<string, unknown>,
  body: string,
): { identity: SyncIdentity | null; problems: string[] } {
  const problems: string[] = [];
  const type = metadata.get('type');
  let identity: SyncIdentity | null = null;
  if (type === 'analytical-finding') {
    problems.push(...conclusionDigestProblems(metadata, body, 'finding-digest'));
    if (metadata.get('retention') !== 'durable') problems.push('Finding retention must be durable');
    identity = { kind: 'finding', digest: String(metadata.get('finding-digest')) };
  } else if (type === 'operational-experience') {
    problems.push(...conclusionDigestProblems(metadata, body, 'experience-digest'));
    if (metadata.get('experience-schema-version') !== 2) {
      problems.push('Experience must use schema version 2');
    }
    const kind = metadata.get('experience-kind');
    if (kind !== 'lesson' && kind !== 'failure') problems.push('Invalid experience kind');
    identity = { kind: 'experience', digest: String(metadata.get('experience-digest')) };
  } else {
    problems.push('Only typed analytical-finding or operational-experience documents sync');
  }
  const status = metadata.get('status');
  if (status !== 'active' && status !== 'superseded') {
    problems.push('Sync requires active or superseded status');
  }
  if (metadata.get('memory-kind') !== 'distilled') problems.push('Sync requires distilled memory');
  if (metadata.get('source-of-truth') !== false)
    problems.push('Sync requires source-of-truth: false');
  if (metadata.has('workstream')) problems.push('Workstream-bound documents never sync');
  if (metadata.has('expires')) problems.push('Expiring documents never sync');
  const factClass = metadata.get('fact-class');
  if (factClass === 'current-state' || factClass === 'recovery-state') {
    problems.push(`Sync cannot retain ${factClass}`);
  }
  return { identity, problems };
}

/**
 * Fail-closed allowlist gate for one durable bundle resource. The document must
 * pass the full project memory document rules plus the stricter typed durable
 * identity contract before it can ever reach apply.
 */
export function inspectDurableCandidate(
  memoryRoot: string,
  targetPath: string,
  resource: BackupResourceContent,
): DurableInspection {
  try {
    assertNoHighConfidenceSecret([resource.content], `Sync resource ${resource.path}`);
    const parsed = parseFrontmatterDocument(resource.content);
    if (!parsed.found) return { ok: false, reasons: ['Missing YAML frontmatter'] };
    const errors: string[] = [];
    const failures = validateMemoryDocument(
      memoryRoot,
      targetPath,
      resource.content,
      sinkIo(errors),
      {
        rootKind: 'project',
      },
    );
    const typed = typedIdentity(parsed.metadata, parsed.body);
    const problems = [...(failures > 0 ? errors : []), ...typed.problems];
    if (problems.length > 0 || !typed.identity || !validSyncDigest(typed.identity.digest)) {
      return { ok: false, reasons: problems.length > 0 ? problems : ['Invalid typed identity'] };
    }
    return { ok: true, identity: typed.identity };
  } catch (error) {
    return { ok: false, reasons: [error instanceof Error ? error.message : String(error)] };
  }
}

interface LocalMemoryFile {
  absPath: string;
  sha256: string;
  nlink: number;
}

interface LocalIdentityEntry {
  relPath: string;
  identity: SyncIdentity;
}

export interface LocalMemoryScan {
  files: Map<string, LocalMemoryFile>;
  identities: LocalIdentityEntry[];
}

/**
 * Read a local memory document as exact bytes: invalid UTF-8 fails closed and
 * the digest always covers the raw bytes, never replacement-decoded text. The
 * returned `content` is the BOM-stripped text for semantic parsing; `bytes`
 * preserves the exact on-disk octets (including any BOM) for raw-byte storage.
 */
export function readSyncLocalDocument(path: string): {
  content: string;
  bytes: Buffer;
  sha256: string;
  nlink: number;
} {
  const entry = lstatSync(path);
  if (!entry.isFile() || entry.isSymbolicLink()) {
    throw new Error(`Sync memory document must be a regular non-symlink file: ${path}`);
  }
  if (entry.size > maximumMemoryDocumentBytes) {
    throw new Error(`Sync memory document exceeds ${maximumMemoryDocumentBytes} bytes: ${path}`);
  }
  const bytes = readFileSync(path);
  let content: string;
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`Sync memory document is not valid UTF-8: ${path}`);
  }
  return { content, bytes, sha256: sha256Bytes(bytes), nlink: entry.nlink };
}

/** Read-only scan of the target memory root; an uninitialized root scans empty. */
export function scanLocalMemory(memoryRoot: string): LocalMemoryScan {
  const files = new Map<string, LocalMemoryFile>();
  const identities: LocalIdentityEntry[] = [];
  if (!existsSync(memoryRoot)) return { files, identities };
  for (const path of markdownFiles(memoryRoot)) {
    const relPath = relative(memoryRoot, path).split(sep).join('/');
    const { content, sha256, nlink } = readSyncLocalDocument(path);
    files.set(relPath, { absPath: path, sha256, nlink });
    const metadata = parseFrontmatterDocument(content).metadata;
    for (const [field, kind] of [
      ['finding-digest', 'finding'],
      ['experience-digest', 'experience'],
    ] as const) {
      const digest = metadata.get(field);
      if (validSyncDigest(digest)) identities.push({ relPath, identity: { kind, digest } });
    }
  }
  return { files, identities };
}
