/**
 * Evaluator-owned structural view of the public `memory search --json` report.
 * Only the fields asserted by the recall E2E oracle are declared; the shape is
 * verified against real CLI output, never imported from the producer under test.
 */
export interface MemorySearchMatch {
  memoryId: string;
  namespace: string;
  kind: string;
  bodyPath: string;
  line: number;
  text: string;
  truncated: boolean;
  state: string;
  requiresReverification: boolean;
  injectable: boolean;
}

export interface MemorySearchReport {
  version: number;
  query: string;
  limit: number;
  truncated: boolean;
  retrieval: {
    requestedMode: 'auto' | 'scan' | 'fulltext';
    usedMode: 'scan' | 'fulltext';
    indexStatus: string;
    cacheKey: string;
    fallbackReason?: string;
  };
  candidates: number;
  matches: MemorySearchMatch[];
  inconclusive: Array<{ memoryId: string; reasonCode: string }>;
  deletionCandidates: Array<{ memoryId: string; bodyPath: string }>;
  skipped: Array<{ source?: string; path: string; reason: string }>;
}
