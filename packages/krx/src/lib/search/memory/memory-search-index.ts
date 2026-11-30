import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Runtime } from '../../../types.js';
import { withExclusiveDirectoryLock } from '../../filesystem/locking/exclusive-lock.js';
import type { DocumentRow } from '../../memory/storage/storage-rows.js';
import { SearchIndexUnavailable } from '../index/search-index-contract.js';
import type { SearchOptions } from '../search.js';
import type { SearchBackend } from '../search-backend.js';
import { loadSearchBackend, validateSearchBackendDocuments } from '../search-backend.js';
import { buildMemorySearchIndex } from './memory-search-build.js';
import {
  corpusRowOf,
  identityMatches,
  type MemoryIndexRow,
  type MemorySearchIndexSnapshot,
  memoryCorpusDigest,
  memoryRowKey,
  memorySearchIndexPath,
  readMemorySearchSnapshot,
  rowKeyOf,
} from './memory-search-contract.js';

/**
 * Full-text index lifecycle over SQL-selected Memory bodies only (WP2 T02-02).
 * Refresh is explicit; load validates policy, corpus identity and file identity
 * before any query. The index is a rebuildable cache, never a fact source.
 */
export interface LoadedMemoryIndex {
  snapshot: MemorySearchIndexSnapshot;
  backend: SearchBackend;
  rowByKey: Map<string, MemoryIndexRow>;
}

export function refreshMemorySearchIndex(
  runtime: Runtime,
  root: string,
  rows: DocumentRow[],
  cacheKey: string,
  options: SearchOptions = {},
  sourceRefsFor: (memoryId: string) => readonly string[],
): void {
  assertRuntimeCanMutate(runtime);
  const path = memorySearchIndexPath(runtime, cacheKey);
  withExclusiveDirectoryLock(
    dirname(path),
    'Memory search index',
    () => buildMemorySearchIndex(path, cacheKey, root, rows, options, sourceRefsFor),
    { cleanupEmptyRootOnFailure: true, directoryMode: 0o700 },
  );
}

export function loadMemorySearchIndex(
  runtime: Runtime,
  root: string,
  rows: DocumentRow[],
  cacheKey: string,
): LoadedMemoryIndex {
  const path = memorySearchIndexPath(runtime, cacheKey);
  const snapshot = readMemorySearchSnapshot(path, cacheKey);
  if (memoryCorpusDigest(rows.map(corpusRowOf)) !== snapshot.corpusDigest) {
    throw new SearchIndexUnavailable('stale', 'Memory search candidate set changed');
  }
  const rowByKey = new Map(snapshot.rows.map((row) => [memoryRowKey(row), row]));
  for (const row of rows) {
    const indexed = rowByKey.get(rowKeyOf(row));
    if (!indexed) {
      throw new SearchIndexUnavailable('stale', 'Memory search candidate lost its index row');
    }
    let entry: ReturnType<typeof lstatSync>;
    try {
      entry = lstatSync(join(root, row.body_path));
    } catch {
      throw new SearchIndexUnavailable('stale', 'Memory body is missing');
    }
    if (!entry.isFile() || entry.isSymbolicLink() || !identityMatches(entry, indexed)) {
      throw new SearchIndexUnavailable('stale', 'Memory body identity changed');
    }
  }
  try {
    const backend = loadSearchBackend(snapshot.index);
    validateSearchBackendDocuments(
      backend,
      snapshot.rows.flatMap((row) => row.chunkIds),
    );
    return { snapshot, backend, rowByKey };
  } catch {
    throw new SearchIndexUnavailable('corrupt', 'Memory search backend cannot be restored');
  }
}
