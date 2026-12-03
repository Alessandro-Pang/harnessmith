import type { MemoryDisclosure, MemoryDocumentStatus } from '../../memory/storage/memory-digest.js';
import type { RelevanceContext } from '../../memory/storage/storage-query.js';
import type { VerificationState } from '../../memory/verification/verification-record.js';
import type { SearchMode } from '../search.js';
import type { SearchScanStats, SearchSkip } from '../search-budget-contract.js';
import type { MemoryRelevancePolicy } from './memory-search-contract.js';

/**
 * Schema 2 Memory search report contract (WP2 T02-02, design §4.2). Disclosure
 * is applied in SQL before ranking; relevance is applied before automatic
 * injection, never to explicit in-namespace search. `auto/fulltext/scan` share
 * the same isolation, corruption, rebuild, unreadable and deletion semantics.
 */
export interface MemorySearchOptions {
  limit?: number;
  maxLineLength?: number;
  maxChunks?: number;
  mode?: SearchMode;
  refreshIndex?: boolean;
  disclosures?: readonly MemoryDisclosure[];
  statuses?: readonly MemoryDocumentStatus[];
  relevance?: RelevanceContext;
  relevancePolicy?: MemoryRelevancePolicy;
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxDurationMs?: number;
}

export interface MemorySearchMatch {
  /** Discriminates a Markdown document hit from a current-profile entry hit. */
  entryKind: 'document' | 'profile';
  memoryId: string;
  namespace: string;
  kind: string;
  bodyPath: string;
  line: number;
  text: string;
  truncated: boolean;
  score?: number;
  matchedFields?: string[];
  state: VerificationState;
  requiresReverification: boolean;
  injectable: boolean;
  /** Present only for `entryKind: 'profile'` hits (global root `profile_entries`). */
  profileKey?: string;
  sourceRef?: string;
  evidence?: 'explicit' | 'observed' | 'inferred';
  confidence?: 'high' | 'medium' | 'low';
}

export interface MemorySearchRetrieval {
  requestedMode: SearchMode;
  usedMode: 'scan' | 'fulltext';
  indexStatus:
    | 'not-requested'
    | 'ready'
    | 'refreshed'
    | 'missing'
    | 'stale'
    | 'corrupt'
    | 'unsupported';
  cacheKey: string;
  fallbackReason?: string;
}

export interface MemorySearchReport {
  version: 1;
  query: string;
  limit: number;
  maxLineLength: number;
  truncated: boolean;
  retrieval: MemorySearchRetrieval;
  candidates: number;
  matches: MemorySearchMatch[];
  /** Relevance-filtered automatic-injection candidates (never the explicit results). */
  injectableMemoryIds: string[];
  inconclusive: Array<{ memoryId: string; reasonCode: string }>;
  /** Only confirmed-absent bodies become deletion candidates; nothing is deleted. */
  deletionCandidates: Array<{ memoryId: string; bodyPath: string }>;
  scanStats: SearchScanStats;
  skipped: SearchSkip[];
}

export interface RawMatch {
  memoryId: string;
  namespace: string;
  kind: string;
  bodyPath: string;
  line: number;
  text: string;
  truncated: boolean;
  score?: number;
  matchedFields?: string[];
}

export interface ScanOutcome {
  matches: RawMatch[];
  inconclusive: Array<{ memoryId: string; reasonCode: string }>;
  deletionCandidates: Array<{ memoryId: string; bodyPath: string }>;
  stats: SearchScanStats;
  skipped: SearchSkip[];
  truncated: boolean;
}
