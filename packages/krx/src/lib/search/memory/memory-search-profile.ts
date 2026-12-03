import type { ProfileEntryRow } from '../../memory/profile/profile-store.js';
import { boundedLine } from '../search.js';
import type { MemorySearchMatch, MemorySearchReport } from './memory-search-report.js';

/**
 * Current-profile retrieval for the global Memory search (schema 2). The
 * authoritative profile lives only in the global root's `profile_entries`; this
 * reads the same rows `profile-list` projects and never copies them into a
 * document or a shared carrier. Profile entries have no Markdown body, so they
 * are matched directly against the key/value text with the same bounded,
 * case-insensitive substring semantics in every retrieval mode. That keeps
 * scan/auto/fulltext/index results identical without touching the file index.
 *
 * Verification semantics: a profile entry is the canonical current projection,
 * not a source-verified document. An explicit/high entry (the only reconcile
 * channel) is reported `fresh` with no reverification; any lower-quality entry
 * stays `unverified`. Provenance is carried by sourceRef/evidence/confidence.
 */
function matchProfileEntries(
  entries: readonly ProfileEntryRow[],
  query: string,
  maxLineLength: number,
): MemorySearchMatch[] {
  const needle = query.toLocaleLowerCase('und');
  if (!needle) return [];
  const matches: MemorySearchMatch[] = [];
  for (const entry of entries) {
    const keyHit = entry.key.toLocaleLowerCase('und').includes(needle);
    const valueHit = entry.value.toLocaleLowerCase('und').includes(needle);
    if (!keyHit && !valueHit) continue;
    const matchedFields = [...(keyHit ? ['key'] : []), ...(valueHit ? ['value'] : [])];
    const line = `${entry.key} | ${entry.value} | ${entry.evidence} | ${entry.confidence}`;
    const bounded = boundedLine(line, maxLineLength);
    const authoritative = entry.evidence === 'explicit' && entry.confidence === 'high';
    matches.push({
      entryKind: 'profile',
      memoryId: `profile:${entry.key}`,
      namespace: 'global',
      kind: 'profile',
      bodyPath: '',
      line: 1,
      text: bounded.text,
      truncated: bounded.truncated,
      matchedFields,
      state: authoritative ? 'fresh' : 'unverified',
      requiresReverification: !authoritative,
      injectable: false,
      profileKey: entry.key,
      sourceRef: entry.source_ref,
      evidence: entry.evidence,
      confidence: entry.confidence,
    });
  }
  return matches;
}

/** Minimal shape of the search context needed to merge profile hits. */
export interface ProfileMergeContext {
  profileEntries: readonly ProfileEntryRow[];
  rows: { length: number };
  query: string;
  limit: number;
  maxLineLength: number;
}

/**
 * Append profile hits to a document report, re-apply the shared result limit and
 * count profile entries as candidates. Profile entries are never injectable and
 * never enter the file index, so this merge is identical in every retrieval mode.
 */
export function withProfileMatches(
  context: ProfileMergeContext,
  base: MemorySearchReport,
): MemorySearchReport {
  const profileMatches = matchProfileEntries(
    context.profileEntries,
    context.query,
    context.maxLineLength,
  );
  let matches = [...base.matches, ...profileMatches];
  let truncated = base.truncated;
  if (matches.length > context.limit) {
    matches = matches.slice(0, context.limit);
    truncated = true;
  }
  return {
    ...base,
    matches,
    truncated,
    candidates: context.rows.length + context.profileEntries.length,
  };
}
