import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { documentBodyIssues } from '../../memory/storage/storage-body.js';
import type { DocumentRow } from '../../memory/storage/storage-rows.js';
import { boundedLine, positiveInteger } from '../search.js';
import {
  emptySearchScanStats,
  recordSearchSkip,
  resolveSearchScanLimits,
  type SearchScanLimits,
  type SearchScanStats,
  type SearchSkip,
} from '../search-budget-contract.js';
import type { MemorySearchOptions, RawMatch, ScanOutcome } from './memory-search-report.js';

/**
 * Bounded scan over SQL-selected bodies only (WP2 T02-02). Unreadable bodies
 * are inconclusive; only confirmed absence forms a deletion candidate. Nothing
 * is ever deleted or rewritten here.
 */
interface ScanState {
  limits: SearchScanLimits;
  stats: SearchScanStats;
  discovery: {
    limits: SearchScanLimits;
    stats: SearchScanStats;
    skipped: SearchSkip[];
    deadline: number;
    candidates: [];
  };
  needle: string;
  resultLimit: number;
  lineLimit: number;
  matches: RawMatch[];
  inconclusive: ScanOutcome['inconclusive'];
  deletionCandidates: ScanOutcome['deletionCandidates'];
  truncated: boolean;
  sourceRefsFor: (memoryId: string) => readonly string[];
}

function scanRow(root: string, row: DocumentRow, state: ScanState): void {
  const path = join(root, row.body_path);
  if (!existsSync(path)) {
    state.deletionCandidates.push({ memoryId: row.memory_id, bodyPath: row.body_path });
    return;
  }
  // The aggregate budget is enforced before the read, not after it: an over-budget
  // body must never be loaded just to discover that it did not fit.
  const remaining = state.limits.maxTotalBytes - state.stats.bytesRead;
  if (remaining < 1 || lstatSync(path).size > remaining) {
    state.inconclusive.push({ memoryId: row.memory_id, reasonCode: 'body-budget-exhausted' });
    recordSearchSkip(state.discovery, {
      source: 'memory',
      path: row.body_path,
      reason: 'max-total-bytes',
    });
    return;
  }
  let read: ReturnType<typeof readBoundedRegularFile>;
  try {
    read = readBoundedRegularFile(path, {
      maxBytes: state.limits.maxFileBytes,
      subject: 'Memory search body',
    });
  } catch {
    state.inconclusive.push({ memoryId: row.memory_id, reasonCode: 'body-unreadable' });
    recordSearchSkip(state.discovery, {
      source: 'memory',
      path: row.body_path,
      reason: 'read-error',
    });
    return;
  }
  if (read.bytes > state.limits.maxTotalBytes - state.stats.bytesRead) {
    state.inconclusive.push({ memoryId: row.memory_id, reasonCode: 'body-budget-exhausted' });
    recordSearchSkip(state.discovery, {
      source: 'memory',
      path: row.body_path,
      reason: 'max-total-bytes',
    });
    return;
  }
  state.stats.filesRead += 1;
  state.stats.bytesRead += read.bytes;
  // Identity gate: a tampered, corrupt or non-canonical body never matches.
  // Schema 2 frontmatter memoryId, canonical body path and the DB contentDigest
  // must all agree; otherwise the row is inconclusive, not a search hit.
  const issues = documentBodyIssues(row, state.sourceRefsFor(row.memory_id), read.content);
  if (issues.length > 0) {
    state.inconclusive.push({ memoryId: row.memory_id, reasonCode: 'body-inconsistent' });
    recordSearchSkip(state.discovery, {
      source: 'memory',
      path: row.body_path,
      reason: 'identity-mismatch',
    });
    return;
  }
  const lines = read.content.split(/\r?\n/u);
  for (const [index, line] of lines.entries()) {
    if (!line.toLocaleLowerCase('und').includes(state.needle)) continue;
    if (state.matches.length === state.resultLimit) {
      state.truncated = true;
      return;
    }
    const bounded = boundedLine(line, state.lineLimit);
    state.matches.push({
      memoryId: row.memory_id,
      namespace: row.namespace,
      kind: row.kind,
      bodyPath: row.body_path,
      line: index + 1,
      text: bounded.text,
      truncated: bounded.truncated,
    });
  }
}

export function scanMemoryBodies(
  root: string,
  rows: DocumentRow[],
  query: string,
  options: MemorySearchOptions,
  sourceRefsFor: (memoryId: string) => readonly string[],
): ScanOutcome {
  const limits = resolveSearchScanLimits(options);
  const stats = emptySearchScanStats();
  stats.searchableFiles = rows.length;
  const skipped: SearchSkip[] = [];
  const state: ScanState = {
    limits,
    stats,
    discovery: {
      limits,
      stats,
      skipped,
      deadline: Date.now() + limits.maxDurationMs,
      candidates: [],
    },
    needle: query.toLocaleLowerCase('und'),
    resultLimit: positiveInteger(options.limit, 50, 'Memory search limit'),
    lineLimit: positiveInteger(options.maxLineLength, 400, 'Memory search line limit'),
    matches: [],
    inconclusive: [],
    deletionCandidates: [],
    truncated: false,
    sourceRefsFor,
  };
  for (const row of rows) {
    if (stats.filesRead >= limits.maxFiles) {
      recordSearchSkip(state.discovery, {
        source: 'memory',
        path: row.body_path,
        reason: 'max-files',
      });
      state.truncated = true;
      break;
    }
    if (Date.now() > state.discovery.deadline) {
      recordSearchSkip(state.discovery, {
        source: 'memory',
        path: row.body_path,
        reason: 'max-duration',
      });
      state.truncated = true;
      break;
    }
    scanRow(root, row, state);
    if (state.truncated) break;
  }
  return {
    matches: state.matches,
    inconclusive: state.inconclusive,
    deletionCandidates: state.deletionCandidates,
    stats,
    skipped,
    truncated: state.truncated,
  };
}

export function emptyScan(): ScanOutcome {
  return {
    matches: [],
    inconclusive: [],
    deletionCandidates: [],
    stats: emptySearchScanStats(),
    skipped: [],
    truncated: false,
  };
}
