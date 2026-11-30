import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import {
  type StorageCheckReport,
  storageCheck,
} from '../../lib/memory/storage/check/storage-check.js';
import { StorageFailureError } from '../../lib/memory/storage/storage-errors.js';
import { detectStorageLayout } from '../../lib/memory/storage/storage-layout.js';
import { queryDocumentRows } from '../../lib/memory/storage/storage-query.js';
import {
  resolveStorageScope,
  withStorageRead,
} from '../../lib/memory/storage/storage-transaction.js';
import type { MemorySearchReport } from '../../lib/search/memory/memory-search-report.js';
import { searchMemoryStorage } from '../../lib/search/memory-search.js';
import type { SearchOptions } from '../../lib/search/search.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import type { Io, Runtime } from '../../types.js';

export interface MemoryListReport {
  version: 1;
  root: string;
  documents: Array<{
    path: string;
    kind: string;
    status: string;
    updated: string;
    title: string;
  }>;
}

/**
 * Fail-closed layout gate shared by the public read commands: only a managed
 * schema 2 root is readable. Legacy Markdown, old frontmatter and unmanaged
 * layouts are rejected with stable errors; nothing is scanned or migrated.
 */
function assertManagedMemoryRoot(root: string): void {
  const layout = detectStorageLayout(root);
  if (layout === 'managed') return;
  if (layout === 'legacy') {
    throw new UnsupportedSchemaError('Memory root layout', 'legacy-markdown', 2);
  }
  throw new StorageFailureError(
    'layout-occupied',
    `Memory root is not a managed schema 2 layout: ${root}`,
  );
}

/** Schema 2 document index served exclusively from the managed SQLite store. */
export function memoryList(
  runtime: Runtime,
  input = '.',
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): MemoryListReport {
  assertNoHighConfidenceSecret([input], 'Memory list request');
  // Same binding gate as memory check: resolve the bound central root (or the
  // independent global root) before touching any managed layout.
  const scope = resolveStorageScope(runtime, input);
  const root = scope.root;
  assertManagedMemoryRoot(root);
  const namespaces =
    scope.rootKind === 'global'
      ? (['global', 'global:shared'] as const)
      : ([scope.namespace] as const);
  const documents = withStorageRead(runtime, input, (db) =>
    queryDocumentRows(db, { namespaces: [...namespaces], limit: 256 }).map((row) => ({
      path: row.body_path,
      kind: row.kind,
      status: row.status,
      updated: row.updated_at,
      title: row.title,
    })),
  );
  const report: MemoryListReport = { version: 1, root, documents };
  if (json) io.log(JSON.stringify(report, null, 2));
  else {
    for (const document of documents) {
      io.log(
        [document.path, document.kind, document.status, document.updated, document.title].join(
          ' | ',
        ),
      );
    }
  }
  return report;
}

function outputMemorySearch(
  report: MemorySearchReport,
  io: Io,
  { json = false }: { json?: boolean } = {},
): void {
  if (json) {
    io.log(JSON.stringify(report, null, 2));
    return;
  }
  for (const match of report.matches) {
    io.log(
      `[${match.namespace}] ${JSON.stringify(match.bodyPath)}:${match.line}:${JSON.stringify(match.text)} ` +
        `[state=${match.state} reverify=${String(match.requiresReverification)}]`,
    );
  }
  if (report.truncated) {
    io.log(`INFO memory search results truncated after ${report.matches.length} matches`);
  }
  if (report.skipped.length > 0) {
    io.log(`INFO memory search skipped ${report.skipped.length} candidate(s)`);
  }
}

/**
 * Schema 2 Memory search: served exclusively from the managed SQLite store via
 * `searchMemoryStorage`. There is no legacy Markdown/frontmatter fallback —
 * legacy, uninitialized and occupied roots fail closed.
 */
export function memorySearch(
  runtime: Runtime,
  input: string,
  query: string,
  io: Io = console,
  { json = false, ...options }: SearchOptions & { json?: boolean } = {},
): number {
  if (!query) throw new Error('Usage: krx memory search <global|project-path> <query>');
  assertNoHighConfidenceSecret([input, query], 'Memory search request');
  const report = searchMemoryStorage(runtime, input, query, {
    ...(options.mode === undefined ? {} : { mode: options.mode }),
    ...(options.refreshIndex === undefined ? {} : { refreshIndex: options.refreshIndex }),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    ...(options.maxLineLength === undefined ? {} : { maxLineLength: options.maxLineLength }),
    ...(options.maxChunks === undefined ? {} : { maxChunks: options.maxChunks }),
    ...(options.maxFiles === undefined ? {} : { maxFiles: options.maxFiles }),
    ...(options.maxFileBytes === undefined ? {} : { maxFileBytes: options.maxFileBytes }),
    ...(options.maxTotalBytes === undefined ? {} : { maxTotalBytes: options.maxTotalBytes }),
    ...(options.maxDurationMs === undefined ? {} : { maxDurationMs: options.maxDurationMs }),
  });
  outputMemorySearch(report, io, { json });
  return report.matches.length > 0 ? 0 : 1;
}

/**
 * Schema 2 `memory check`: SQLite integrity, schema contract, DB↔body
 * identity/digest, Core reachability and the recovery scene, served only from
 * the managed store. Legacy, uninitialized and occupied roots fail closed;
 * there is no Markdown/frontmatter validation fallback. Repair only happens
 * through the explicit `memory recover` owner.
 */
export function memoryCheck(
  runtime: Runtime,
  input = '.',
  io: Io = console,
  { indexed = false, json = false }: { indexed?: boolean; json?: boolean } = {},
): StorageCheckReport & { indexed: boolean } {
  assertNoHighConfidenceSecret([input], 'Memory check request');
  // Binding gate before any read: project scope requires a bound central
  // identity. An unbound or conflicting checkout `.agent-docs` — even a
  // managed schema 2 layout — is never opened through the snapshot path.
  const scope = resolveStorageScope(runtime, input);
  const root = scope.root;
  assertManagedMemoryRoot(root);
  const report = storageCheck(root);
  if (!report.valid) {
    for (const issue of report.issues) io.error(issue);
    throw new Error(
      `Memory check failed: ${report.issues.length} issue(s); typed writers are closed until the listed documents are repaired (krx memory recover)`,
    );
  }
  const result = { ...report, indexed };
  if (json) io.log(JSON.stringify(result, null, 2));
  else io.log(`Memory check passed: ${root}`);
  return result;
}

export { resolveMemoryRoot } from '../../lib/memory/core/memory-path.js';
