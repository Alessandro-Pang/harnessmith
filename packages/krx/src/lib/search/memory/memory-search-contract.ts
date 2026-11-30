import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import type { Runtime } from '../../../types.js';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import type { MemoryDisclosure, MemoryDocumentKind } from '../../memory/storage/memory-digest.js';
import type { MemoryNamespace } from '../../memory/storage/memory-identity.js';
import { storageCacheKey } from '../../memory/storage/storage-query.js';
import type { DocumentRow } from '../../memory/storage/storage-rows.js';
import {
  indexFormatVersion,
  runtimeIcuVersion,
  SearchIndexUnavailable,
  sha256,
} from '../index/search-index-contract.js';
import { searchBackendName, searchBackendVersion, searchPolicyDigest } from '../search-backend.js';
import { searchAnalyzerVersion } from '../search-tokenizer.js';

/**
 * Memory storage search contract (WP2 T02-02, design §4.2). The cache/index key
 * includes namespace, root kind, index policy, disclosure and relevance policy;
 * index row identity includes namespace, kind and memoryId. The index only
 * covers disclosure-filtered Markdown bodies selected by SQL — it never copies
 * authoritative metadata and never falls back to legacy frontmatter.
 */
const memoryIndexPolicy = 'selected-body-v1';
const memoryRelevancePolicies = ['auto-inject', 'explicit-only'] as const;
export type MemoryRelevancePolicy = (typeof memoryRelevancePolicies)[number];

export interface MemorySearchCacheKeyInput {
  rootKind: 'global' | 'project';
  namespaces: readonly MemoryNamespace[];
  disclosures: readonly MemoryDisclosure[];
  relevancePolicy: MemoryRelevancePolicy;
  indexPolicy?: string;
}

export function memorySearchCacheKey(input: MemorySearchCacheKeyInput): string {
  return storageCacheKey({
    rootKind: input.rootKind,
    namespaces: input.namespaces,
    disclosures: input.disclosures,
    relevancePolicy: input.relevancePolicy,
    indexPolicy: input.indexPolicy ?? memoryIndexPolicy,
  }).replace(/^sha256:/, '');
}

export function memorySearchIndexPath(runtime: Runtime, cacheKey: string): string {
  if (!/^[a-f0-9]{64}$/.test(cacheKey))
    throw new Error(`Invalid memory search cache key: ${cacheKey}`);
  const path = join(runtime.stateRoot, 'search', 'memory', cacheKey, 'index-v1.json');
  assertSafePath(dirname(runtime.stateRoot), path);
  return path;
}

/** Index row identity: namespace + kind + memoryId (never rowid or path alone). */
export interface MemoryIndexRow {
  memoryId: string;
  namespace: MemoryNamespace;
  kind: MemoryDocumentKind;
  bodyPath: string;
  contentDigest: string;
  fileDigest: string;
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  chunkIds: string[];
}

export function memoryRowKey(row: Pick<MemoryIndexRow, 'namespace' | 'kind' | 'memoryId'>): string {
  return `${row.namespace}|${row.kind}|${row.memoryId}`;
}

export interface MemorySearchIndexSnapshot {
  formatVersion: 1;
  cacheKey: string;
  backend: { name: string; version: string };
  analyzer: { version: number; icu: string };
  policyDigest: string;
  builtAt: string;
  updatedAt: string;
  corpusDigest: string;
  indexDigest: string;
  rows: MemoryIndexRow[];
  index: unknown;
}

/** Corpus identity is the SQL candidate set, not file bytes. */
export function memoryCorpusDigest(
  rows: ReadonlyArray<Pick<MemoryIndexRow, 'memoryId' | 'namespace' | 'kind' | 'contentDigest'>>,
): string {
  return sha256(
    JSON.stringify(
      [...rows]
        .sort((left, right) => left.memoryId.localeCompare(right.memoryId))
        .map((row) => [row.memoryId, row.namespace, row.kind, row.contentDigest]),
    ),
  );
}

const maxMemoryIndexBytes = 64 * 1024 * 1024;

function validIndexRow(value: unknown): value is MemoryIndexRow {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<MemoryIndexRow>;
  return (
    typeof row.memoryId === 'string' &&
    typeof row.namespace === 'string' &&
    typeof row.kind === 'string' &&
    typeof row.bodyPath === 'string' &&
    typeof row.contentDigest === 'string' &&
    typeof row.fileDigest === 'string' &&
    ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].every(
      (field) => typeof row[field as keyof MemoryIndexRow] === 'number',
    ) &&
    Array.isArray(row.chunkIds) &&
    row.chunkIds.every((id) => typeof id === 'string')
  );
}

function validSnapshot(value: unknown): value is MemorySearchIndexSnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<MemorySearchIndexSnapshot>;
  return (
    candidate.formatVersion === indexFormatVersion &&
    typeof candidate.cacheKey === 'string' &&
    typeof candidate.policyDigest === 'string' &&
    typeof candidate.builtAt === 'string' &&
    typeof candidate.updatedAt === 'string' &&
    typeof candidate.corpusDigest === 'string' &&
    typeof candidate.indexDigest === 'string' &&
    Array.isArray(candidate.rows) &&
    candidate.rows.every(validIndexRow) &&
    candidate.index !== undefined &&
    Boolean(candidate.backend && typeof candidate.backend === 'object') &&
    Boolean(candidate.analyzer && typeof candidate.analyzer === 'object')
  );
}

export function readMemorySearchSnapshot(
  path: string,
  cacheKey: string,
): MemorySearchIndexSnapshot {
  if (!existsSync(path))
    throw new SearchIndexUnavailable('missing', 'Memory search index is missing');
  let value: unknown;
  try {
    value = JSON.parse(
      readBoundedRegularFile(path, {
        maxBytes: maxMemoryIndexBytes,
        subject: 'Memory search index',
      }).content,
    );
  } catch {
    throw new SearchIndexUnavailable('corrupt', 'Memory search index cannot be read');
  }
  if (!validSnapshot(value)) {
    throw new SearchIndexUnavailable('corrupt', 'Memory search index format is invalid');
  }
  if (
    value.cacheKey !== cacheKey ||
    value.backend.name !== searchBackendName ||
    value.backend.version !== searchBackendVersion ||
    value.analyzer.version !== searchAnalyzerVersion ||
    value.analyzer.icu !== runtimeIcuVersion ||
    value.policyDigest !== searchPolicyDigest
  ) {
    throw new SearchIndexUnavailable('unsupported', 'Memory search index policy is incompatible');
  }
  if (
    value.corpusDigest !== memoryCorpusDigest(value.rows) ||
    value.indexDigest !== sha256(JSON.stringify(value.index))
  ) {
    throw new SearchIndexUnavailable('corrupt', 'Memory search index integrity check failed');
  }
  return value;
}

export function serializeMemorySearchSnapshot(snapshot: MemorySearchIndexSnapshot): string {
  const serialized = `${JSON.stringify(snapshot)}\n`;
  if (Buffer.byteLength(serialized, 'utf8') > maxMemoryIndexBytes) {
    throw new SearchIndexUnavailable(
      'stale',
      'Memory search index exceeds its serialized byte budget',
    );
  }
  return serialized;
}

export function rowKeyOf(row: DocumentRow): string {
  return memoryRowKey({
    namespace: row.namespace as MemoryNamespace,
    kind: row.kind as MemoryDocumentKind,
    memoryId: row.memory_id,
  });
}

export function corpusRowOf(
  row: DocumentRow,
): Pick<MemoryIndexRow, 'memoryId' | 'namespace' | 'kind' | 'contentDigest'> {
  return {
    memoryId: row.memory_id,
    namespace: row.namespace as MemoryNamespace,
    kind: row.kind as MemoryDocumentKind,
    contentDigest: row.content_digest,
  };
}

export function identityMatches(
  left: Pick<MemoryIndexRow, 'dev' | 'ino' | 'size' | 'mtimeMs' | 'ctimeMs'>,
  right: Pick<MemoryIndexRow, 'dev' | 'ino' | 'size' | 'mtimeMs' | 'ctimeMs'>,
): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs
  );
}
