import { join } from 'node:path';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { sha256Text } from '../../memory/storage/canonical-json.js';
import { maximumStorageBodyBytes } from '../../memory/storage/check/storage-check.js';
import { SearchIndexUnavailable } from '../index/search-index-contract.js';
import { boundedLine, positiveInteger, type SearchOptions } from '../search.js';
import { type SearchBackendResult, searchBackend } from '../search-backend.js';
import { tokenizeSearchText } from '../search-tokenizer.js';
import type { MemoryIndexRow } from './memory-search-contract.js';
import type { LoadedMemoryIndex } from './memory-search-index.js';

/** Query-side retrieval over a validated loaded index (WP2 T02-02). */
export interface MemoryIndexMatch {
  memoryId: string;
  namespace: string;
  kind: string;
  bodyPath: string;
  line: number;
  text: string;
  truncated: boolean;
  score: number;
  matchedFields: string[];
}

function deterministicResults(results: SearchBackendResult[]): SearchBackendResult[] {
  return results.sort(
    (left, right) =>
      right.score - left.score ||
      left.path.localeCompare(right.path) ||
      left.lineStart - right.lineStart ||
      String(left.id).localeCompare(String(right.id)),
  );
}

function snippetLines(
  root: string,
  row: MemoryIndexRow,
  maxSnippetBytes: number,
  account: { bytesRead: number },
): string[] {
  let content: string;
  try {
    const read = readBoundedRegularFile(join(root, row.bodyPath), {
      maxBytes: maximumStorageBodyBytes,
      subject: 'Indexed memory body',
    });
    content = read.content;
    account.bytesRead += read.bytes;
  } catch {
    throw new SearchIndexUnavailable('stale', 'Indexed memory body is unreadable');
  }
  if (account.bytesRead > maxSnippetBytes) {
    throw new SearchIndexUnavailable('stale', 'Indexed memory snippets exceeded the byte budget');
  }
  if (sha256Text(content) !== row.fileDigest) {
    throw new SearchIndexUnavailable('stale', 'Indexed memory body changed');
  }
  return content.split(/\r?\n/u);
}

function matchedLineIndex(lines: string[], result: SearchBackendResult): number {
  const matchedTerms = new Set(result.terms);
  const matches = (line: string) => tokenizeSearchText(line).some((term) => matchedTerms.has(term));
  const section = lines.slice(result.lineStart - 1, result.lineEnd);
  const sectionLine = section.findIndex(matches);
  const globalLine =
    sectionLine >= 0 ? result.lineStart - 1 + sectionLine : lines.findIndex(matches);
  return globalLine >= 0 ? globalLine : result.lineStart - 1;
}

export function queryMemorySearchIndex(
  query: string,
  root: string,
  loaded: LoadedMemoryIndex,
  options: SearchOptions = {},
): { matches: MemoryIndexMatch[]; truncated: boolean; bytesRead: number; filesRead: number } {
  const limit = positiveInteger(options.limit, 50, 'Memory search limit');
  const maxLineLength = positiveInteger(options.maxLineLength, 400, 'Memory search line limit');
  const maxSnippetBytes = options.maxTotalBytes ?? 8 * 1024 * 1024;
  const results = deterministicResults(searchBackend(loaded.backend, query));
  const contents = new Map<string, string[]>();
  const account = { bytesRead: 0 };
  const matches: MemoryIndexMatch[] = [];
  for (const result of results.slice(0, limit)) {
    const row = loaded.rowByKey.get(result.path);
    if (!row) throw new SearchIndexUnavailable('stale', 'An indexed memory result lost its row');
    let lines = contents.get(row.memoryId);
    if (!lines) {
      lines = snippetLines(root, row, maxSnippetBytes, account);
      contents.set(row.memoryId, lines);
    }
    const lineIndex = matchedLineIndex(lines, result);
    const bounded = boundedLine(lines[lineIndex] || '', maxLineLength);
    matches.push({
      memoryId: row.memoryId,
      namespace: row.namespace,
      kind: row.kind,
      bodyPath: row.bodyPath,
      line: lineIndex + 1,
      text: bounded.text,
      truncated: bounded.truncated,
      score: result.score,
      matchedFields: [...new Set(Object.values(result.match).flat())].sort(),
    });
  }
  return {
    matches,
    truncated: results.length > limit,
    bytesRead: account.bytesRead,
    filesRead: contents.size,
  };
}
