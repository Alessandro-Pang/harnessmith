import type { Runtime } from '../../types.js';
import { type ProfileEntryRow, readProfileEntries } from '../memory/profile/profile-store.js';
import type { MemoryNamespace } from '../memory/storage/memory-identity.js';
import { storageQueryRowLimit } from '../memory/storage/storage-db.js';
import { StorageFailureError } from '../memory/storage/storage-errors.js';
import { detectStorageLayout } from '../memory/storage/storage-layout.js';
import {
  filterByRelevance,
  queryDocumentRows,
  rankDocumentRows,
} from '../memory/storage/storage-query.js';
import type { DocumentRow } from '../memory/storage/storage-rows.js';
import { readDocumentSources } from '../memory/storage/storage-rows.js';
import {
  resolveStorageScope,
  type StorageScope,
  withStorageRead,
} from '../memory/storage/storage-transaction.js';
import type { VerificationIdentity } from '../memory/verification/source-verification.js';
import { effectiveVerificationState } from '../memory/verification/verification-state.js';
import { assertNoHighConfidenceSecret } from '../security/secret-hygiene.js';
import { SearchIndexUnavailable } from './index/search-index-contract.js';
import { memorySearchCacheKey } from './memory/memory-search-contract.js';
import { loadMemorySearchIndex, refreshMemorySearchIndex } from './memory/memory-search-index.js';
import { withProfileMatches } from './memory/memory-search-profile.js';
import { queryMemorySearchIndex } from './memory/memory-search-query.js';
import type {
  MemorySearchMatch,
  MemorySearchOptions,
  MemorySearchReport,
  MemorySearchRetrieval,
  RawMatch,
  ScanOutcome,
} from './memory/memory-search-report.js';
import { emptyScan, scanMemoryBodies } from './memory/memory-search-scan.js';
import { positiveInteger, type SearchMode } from './search.js';

/**
 * Schema 2 Memory search entry point (WP2 T02-02, design §4.2). A missing or
 * corrupt DB fails closed — there is no legacy frontmatter fallback.
 */
interface SearchContext {
  runtime: Runtime;
  root: string;
  query: string;
  mode: SearchMode;
  limit: number;
  maxLineLength: number;
  cacheKey: string;
  rows: DocumentRow[];
  profileEntries: ProfileEntryRow[];
  identity: VerificationIdentity;
  injectableMemoryIds: string[];
  options: MemorySearchOptions;
  sourceRefsFor: (memoryId: string) => readonly string[];
}

function annotate(context: SearchContext, raw: RawMatch[]): MemorySearchMatch[] {
  const rowById = new Map(context.rows.map((row) => [row.memory_id, row]));
  return raw.map((match) => {
    const row = rowById.get(match.memoryId);
    const verification = row
      ? effectiveVerificationState(
          context.runtime.stateRoot,
          row.namespace as MemoryNamespace,
          row,
          context.identity,
        )
      : { state: 'unverified' as const, reasonCode: 'document-missing' };
    return {
      ...match,
      entryKind: 'document' as const,
      state: verification.state,
      requiresReverification: verification.state !== 'fresh',
      injectable: context.injectableMemoryIds.includes(match.memoryId),
    };
  });
}

function scanReport(
  context: SearchContext,
  scan: ScanOutcome,
  indexStatus: MemorySearchRetrieval['indexStatus'],
  fallbackReason?: string,
): MemorySearchReport {
  return {
    version: 1,
    query: context.query,
    limit: context.limit,
    maxLineLength: context.maxLineLength,
    truncated: scan.truncated,
    retrieval: {
      requestedMode: context.mode,
      usedMode: 'scan',
      indexStatus,
      cacheKey: context.cacheKey,
      ...(fallbackReason ? { fallbackReason } : {}),
    },
    candidates: context.rows.length,
    matches: annotate(context, scan.matches),
    injectableMemoryIds: context.injectableMemoryIds,
    inconclusive: scan.inconclusive,
    deletionCandidates: scan.deletionCandidates,
    scanStats: scan.stats,
    skipped: scan.skipped,
  };
}

/**
 * A strict (`--mode fulltext` or `--refresh-index`) index failure. Callers must not
 * downgrade it to a skipped source: the documented contract is a hard failure.
 */
export class MemorySearchStrictError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'MemorySearchStrictError';
  }
}

function executeMemorySearch(context: SearchContext): MemorySearchReport {
  const { runtime, root, rows, cacheKey, options, mode } = context;
  if (mode === 'scan') {
    return withProfileMatches(
      context,
      scanReport(
        context,
        scanMemoryBodies(root, rows, context.query, options, context.sourceRefsFor),
        'not-requested',
      ),
    );
  }
  if (options.refreshIndex) {
    refreshMemorySearchIndex(runtime, root, rows, cacheKey, options, context.sourceRefsFor);
  }
  try {
    const loaded = loadMemorySearchIndex(runtime, root, rows, cacheKey);
    const queried = queryMemorySearchIndex(context.query, root, loaded, options);
    const scan = emptyScan();
    scan.stats.filesRead = queried.filesRead;
    scan.stats.bytesRead = queried.bytesRead;
    return withProfileMatches(context, {
      ...scanReport(context, scan, options.refreshIndex ? 'refreshed' : 'ready'),
      truncated: queried.truncated,
      retrieval: {
        requestedMode: mode,
        usedMode: 'fulltext',
        indexStatus: options.refreshIndex ? 'refreshed' : 'ready',
        cacheKey,
      },
      matches: annotate(context, queried.matches),
    });
  } catch (error) {
    const unavailable =
      error instanceof SearchIndexUnavailable
        ? error
        : new SearchIndexUnavailable('corrupt', 'Memory search index query failed');
    if (mode === 'fulltext' || options.refreshIndex) {
      throw new MemorySearchStrictError(
        `Memory search index is ${unavailable.status}; rerun with --refresh-index`,
        { cause: unavailable },
      );
    }
    return withProfileMatches(
      context,
      scanReport(
        context,
        scanMemoryBodies(root, rows, context.query, options, context.sourceRefsFor),
        unavailable.status,
        unavailable.message,
      ),
    );
  }
}

function searchContext(
  runtime: Runtime,
  scope: StorageScope,
  db: Parameters<typeof queryDocumentRows>[0],
  query: string,
  options: MemorySearchOptions,
): SearchContext {
  const namespaces: MemoryNamespace[] =
    scope.rootKind === 'global' ? ['global', 'global:shared'] : [scope.namespace];
  const disclosures = options.disclosures ?? ['project', 'shared'];
  // Disclosure is applied in SQL before any ranking or full-text retrieval.
  const rows = rankDocumentRows(
    queryDocumentRows(db, {
      namespaces,
      disclosures,
      ...(options.statuses ? { statuses: options.statuses } : {}),
      limit: storageQueryRowLimit,
    }),
  );
  const relevancePolicy = options.relevancePolicy ?? 'auto-inject';
  // The current profile is global-only; a project scope never reads it, so
  // project isolation holds even if a project store carried profile rows.
  const profileEntries = scope.rootKind === 'global' ? readProfileEntries(db) : [];
  return {
    runtime,
    root: scope.root,
    query,
    mode: options.mode ?? 'auto',
    limit: positiveInteger(options.limit, 50, 'Memory search limit'),
    maxLineLength: positiveInteger(options.maxLineLength, 400, 'Memory search line limit'),
    cacheKey: memorySearchCacheKey({
      rootKind: scope.rootKind,
      namespaces,
      disclosures,
      relevancePolicy,
    }),
    rows,
    profileEntries,
    identity: {
      projectId: scope.context.projectId,
      workspaceId: scope.context.workspaceId,
    },
    injectableMemoryIds:
      relevancePolicy === 'auto-inject'
        ? filterByRelevance(rows, options.relevance ?? {}).map((row) => row.memory_id)
        : [],
    options,
    sourceRefsFor: (memoryId) => readDocumentSources(db, memoryId),
  };
}

export function searchMemoryStorage(
  runtime: Runtime,
  scopeInput: string,
  query: string,
  options: MemorySearchOptions = {},
): MemorySearchReport {
  assertNoHighConfidenceSecret([query, scopeInput], 'Memory search request');
  if (!query) throw new Error('Usage: krx memory search <global|project-path> <query>');
  const scope = resolveStorageScope(runtime, scopeInput);
  const layout = detectStorageLayout(scope.root);
  if (layout !== 'managed') {
    throw new StorageFailureError(
      layout === 'legacy' ? 'storage-inconsistent' : 'layout-occupied',
      `Memory root is not a managed schema 2 layout: ${scope.root}`,
    );
  }
  const mode = options.mode ?? 'auto';
  if (mode === 'scan' && options.refreshIndex) {
    throw new Error('--refresh-index cannot be combined with --mode scan');
  }
  return withStorageRead(runtime, scopeInput, (db) =>
    executeMemorySearch(searchContext(runtime, scope, db, query, options)),
  );
}
