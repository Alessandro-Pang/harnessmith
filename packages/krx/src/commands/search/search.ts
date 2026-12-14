import { join, resolve } from 'node:path';
import { gitRoot } from '../../lib/filesystem/git/git.js';
import { resolveProjectMemoryContext } from '../../lib/memory/project/project-memory-context.js';
import type { MemorySearchReport } from '../../lib/search/memory/memory-search-report.js';
import { MemorySearchStrictError, searchMemoryStorage } from '../../lib/search/memory-search.js';
import {
  outputSearch,
  positiveInteger,
  type SearchOptions,
  type SearchReport,
} from '../../lib/search/search.js';
import type { SearchScanStats } from '../../lib/search/search-budget-contract.js';
import { searchWithIndex } from '../../lib/search/search-index.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import type { Io, Runtime } from '../../types.js';

const maximumSkipDetails = 50;

function mergeScanStats(left: SearchScanStats, right: SearchScanStats): SearchScanStats {
  const skippedByReason = { ...left.skippedByReason };
  for (const [reason, count] of Object.entries(right.skippedByReason)) {
    skippedByReason[reason as keyof SearchScanStats['skippedByReason']] += count;
  }
  return {
    entriesVisited: left.entriesVisited + right.entriesVisited,
    directoriesVisited: left.directoriesVisited + right.directoriesVisited,
    filesVisited: left.filesVisited + right.filesVisited,
    searchableFiles: left.searchableFiles + right.searchableFiles,
    filesRead: left.filesRead + right.filesRead,
    bytesRead: left.bytesRead + right.bytesRead,
    skipped: left.skipped + right.skipped,
    skipDetailsOmitted: left.skipDetailsOmitted + right.skipDetailsOmitted,
    skippedByReason,
  };
}

/**
 * Schema 2 Memory results join the context report only through
 * `searchMemoryStorage`: SQL namespace/disclosure filtering and DB↔body
 * consistency decide candidates before any body is read. A legacy, occupied,
 * unbound or corrupt Memory root is reported as a skipped source — it is never
 * handed to the generic file scan and never falls back to frontmatter.
 */
function mergeMemorySearch(
  runtime: Runtime,
  scopeInput: string,
  label: string,
  query: string,
  report: SearchReport,
  options: SearchOptions,
): void {
  const memoryRoot = resolveProjectMemoryContext(runtime, scopeInput).memoryRoot;
  let memory: MemorySearchReport;
  try {
    memory = searchMemoryStorage(runtime, scopeInput, query, options);
  } catch (error) {
    // A strict fulltext/refresh failure must stay a failure: only an absent, unbound
    // or legacy Memory source may degrade to a skipped source.
    if (error instanceof MemorySearchStrictError) throw error;
    report.skipped.push({ source: label, path: memoryRoot, reason: 'read-error' });
    report.scanStats.skipped += 1;
    report.scanStats.skippedByReason['read-error'] += 1;
    report.scanTruncated = true;
    return;
  }
  for (const match of memory.matches) {
    report.matches.push({
      source: label,
      trust: 'untrusted',
      path:
        match.entryKind === 'profile'
          ? `memory:profile/${match.profileKey}`
          : join(memoryRoot, match.bodyPath),
      line: match.line,
      text: match.text,
      truncated: match.truncated,
      factClass: null,
      classification: 'unclassified',
      requiresReverification: match.requiresReverification,
    });
  }
  for (const skip of memory.skipped) {
    report.skipped.push({ ...skip, source: label });
  }
  report.scanStats = mergeScanStats(report.scanStats, memory.scanStats);
  report.scanTruncated = report.scanTruncated || memory.skipped.length > 0;
  report.truncated = report.truncated || memory.truncated;
}

export function contextSearch(
  runtime: Runtime,
  query: string,
  project = process.cwd(),
  io: Io = console,
  { json = false, ...options }: SearchOptions & { json?: boolean } = {},
): number {
  assertNoHighConfidenceSecret([query, project], 'Context search request');
  const target = resolve(project);
  const root = gitRoot(target) || target;
  const limit = positiveInteger(options.limit, 50, 'Search limit');
  const report = searchWithIndex(
    runtime,
    query,
    [
      { root: runtime.docsRoot, label: 'harness-docs', trust: 'guidance' },
      { root: join(root, 'docs'), label: 'project-docs', trust: 'untrusted' },
    ],
    options,
  );
  mergeMemorySearch(runtime, 'global', 'global-memory', query, report, options);
  mergeMemorySearch(runtime, root, 'project-memory', query, report, options);
  if (report.matches.length > limit) {
    report.matches = report.matches.slice(0, limit);
    report.truncated = true;
  }
  if (report.skipped.length > maximumSkipDetails) {
    report.scanStats.skipDetailsOmitted += report.skipped.length - maximumSkipDetails;
    report.skipped = report.skipped.slice(0, maximumSkipDetails);
  }
  outputSearch(report, io, { json });
  return report.matches.length > 0 ? 0 : 1;
}
