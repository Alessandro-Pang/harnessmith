import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { sha256Text } from '../../memory/storage/canonical-json.js';
import {
  maximumStorageBodyBytes,
  readStorageBody,
} from '../../memory/storage/check/storage-check.js';
import { documentBodyIssues } from '../../memory/storage/storage-body.js';
import type { DocumentRow } from '../../memory/storage/storage-rows.js';
import { assertNoHighConfidenceSecret } from '../../security/secret-hygiene.js';
import {
  resolveIndexMaxChunks,
  runtimeIcuVersion,
  SearchIndexUnavailable,
  sha256,
} from '../index/search-index-contract.js';
import type { SearchOptions } from '../search.js';
import {
  createSearchBackend,
  loadSearchBackend,
  type SearchBackend,
  searchBackendName,
  searchBackendVersion,
  searchPolicyDigest,
  serializeSearchBackend,
  validateSearchBackendDocuments,
} from '../search-backend.js';
import { chunkSearchDocument } from '../search-chunks.js';
import { searchAnalyzerVersion } from '../search-tokenizer.js';
import {
  corpusRowOf,
  identityMatches,
  type MemoryIndexRow,
  type MemorySearchIndexSnapshot,
  memoryCorpusDigest,
  memoryRowKey,
  readMemorySearchSnapshot,
  rowKeyOf,
  serializeMemorySearchSnapshot,
} from './memory-search-contract.js';

/**
 * Explicit index refresh over SQL-selected bodies (WP2 T02-02). Unreadable or
 * missing bodies abort the refresh without destroying the previous snapshot;
 * budgets are deterministic entries/bytes, never machine timing alone.
 */
interface BuildState {
  backend: SearchBackend;
  chunkCount: number;
  maxChunks: number;
  remainingBytes: number;
  maxFileBytes: number;
}

function accountForChunks(state: BuildState, count: number): void {
  state.chunkCount += count;
  if (state.chunkCount > state.maxChunks) {
    throw new SearchIndexUnavailable(
      'stale',
      'Memory search index refresh exceeded its chunk budget',
    );
  }
}

function loadPreviousBackend(
  path: string,
  cacheKey: string,
): { previous: MemorySearchIndexSnapshot | null; backend: SearchBackend } {
  let previous: MemorySearchIndexSnapshot | null = null;
  try {
    previous = readMemorySearchSnapshot(path, cacheKey);
  } catch {
    previous = null;
  }
  try {
    const backend = previous ? loadSearchBackend(previous.index) : createSearchBackend();
    if (previous) {
      validateSearchBackendDocuments(
        backend,
        previous.rows.flatMap((row) => row.chunkIds),
      );
    }
    return { previous, backend };
  } catch {
    return { previous: null, backend: createSearchBackend() };
  }
}

function indexRowFor(
  root: string,
  row: DocumentRow,
  old: MemoryIndexRow | undefined,
  state: BuildState,
  sourceRefsFor: (memoryId: string) => readonly string[],
): MemoryIndexRow {
  const key = rowKeyOf(row);
  const bodyAbs = join(root, row.body_path);
  if (!existsSync(bodyAbs)) {
    throw new SearchIndexUnavailable('stale', 'Memory body is missing during index refresh');
  }
  const entry = lstatSync(bodyAbs);
  if (entry.size > state.maxFileBytes || entry.size > state.remainingBytes) {
    throw new SearchIndexUnavailable(
      'stale',
      'Memory search index refresh exceeded its byte budget',
    );
  }
  let content: string;
  try {
    content = readStorageBody(root, row.body_path);
  } catch {
    throw new SearchIndexUnavailable('stale', 'Memory body is unreadable during index refresh');
  }
  state.remainingBytes -= Buffer.byteLength(content, 'utf8');
  // Identity gate before any reuse or chunking: the schema 2 frontmatter
  // memoryId, canonical body path and DB contentDigest must agree. A tampered
  // or corrupt body aborts the refresh (previous snapshot preserved) and is
  // never indexed as fresh, even when its file stat identity looks unchanged.
  const issues = documentBodyIssues(row, sourceRefsFor(row.memory_id), content);
  if (issues.length > 0) {
    throw new SearchIndexUnavailable(
      'stale',
      `Memory body failed identity/digest verification during index refresh: ${row.body_path}`,
    );
  }
  assertNoHighConfidenceSecret([row.body_path, content], 'Memory search index source');
  const fileDigest = sha256Text(content);
  const identity = {
    dev: entry.dev,
    ino: entry.ino,
    size: entry.size,
    mtimeMs: entry.mtimeMs,
    ctimeMs: entry.ctimeMs,
  };
  if (old && old.fileDigest === fileDigest && identityMatches(entry, old)) {
    accountForChunks(state, old.chunkIds.length);
    return { ...old, contentDigest: row.content_digest, ...identity };
  }
  const chunks = chunkSearchDocument({ content, relativePath: row.body_path, sourceIndex: 0 });
  accountForChunks(state, chunks.length);
  for (const id of old?.chunkIds ?? []) state.backend.discard(id);
  state.backend.addAll(
    chunks.map((chunk) => ({ ...chunk, id: `${key}:${chunk.id}`, path: key, sourceIndex: 0 })),
  );
  return {
    ...corpusRowOf(row),
    bodyPath: row.body_path,
    fileDigest,
    ...identity,
    chunkIds: chunks.map((chunk) => `${key}:${chunk.id}`),
  };
}

export function buildMemorySearchIndex(
  path: string,
  cacheKey: string,
  root: string,
  rows: DocumentRow[],
  options: SearchOptions,
  sourceRefsFor: (memoryId: string) => readonly string[],
): void {
  const deadline = Date.now() + (options.maxDurationMs ?? 60_000);
  const { previous, backend } = loadPreviousBackend(path, cacheKey);
  const state: BuildState = {
    backend,
    chunkCount: 0,
    maxChunks: resolveIndexMaxChunks(options),
    remainingBytes: options.maxTotalBytes ?? 32 * 1024 * 1024,
    maxFileBytes: options.maxFileBytes ?? maximumStorageBodyBytes,
  };
  const previousRows = new Map((previous?.rows ?? []).map((row) => [memoryRowKey(row), row]));
  const nextRows: MemoryIndexRow[] = [];
  const ordered = [...rows].sort((left, right) => left.memory_id.localeCompare(right.memory_id));
  for (const row of ordered) {
    if (Date.now() > deadline) {
      throw new SearchIndexUnavailable(
        'stale',
        'Memory search index refresh exceeded its time budget',
      );
    }
    const key = rowKeyOf(row);
    const old = previousRows.get(key);
    previousRows.delete(key);
    nextRows.push(indexRowFor(root, row, old, state, sourceRefsFor));
  }
  for (const removed of previousRows.values()) {
    for (const id of removed.chunkIds) backend.discard(id);
  }
  validateSearchBackendDocuments(
    backend,
    nextRows.flatMap((row) => row.chunkIds),
  );
  const now = new Date().toISOString();
  const serialized = serializeSearchBackend(backend);
  const snapshot: MemorySearchIndexSnapshot = {
    formatVersion: 1,
    cacheKey,
    backend: { name: searchBackendName, version: searchBackendVersion },
    analyzer: { version: searchAnalyzerVersion, icu: runtimeIcuVersion },
    policyDigest: searchPolicyDigest,
    builtAt: previous?.builtAt ?? now,
    updatedAt: now,
    corpusDigest: memoryCorpusDigest(nextRows),
    indexDigest: sha256(JSON.stringify(serialized)),
    rows: nextRows,
    index: serialized,
  };
  atomicWrite(path, serializeMemorySearchSnapshot(snapshot), 0o600);
}
