import type { Runtime } from '../../../types.js';
import type { MemoryCandidate } from '../input/memory-candidate-discovery.js';
import type { MemoryScopeOptions } from '../project/memory-scope.js';
import { canonicalSet } from '../storage/canonical-json.js';
import { parseBodyDocument } from '../storage/memory-digest.js';
import { documentConsistencyIssues, readStorageBody } from '../storage/storage-body.js';
import { StorageFailureError } from '../storage/storage-errors.js';
import { metadataWithSources, readDocumentRow } from '../storage/storage-rows.js';
import { withStorageTransaction } from '../storage/storage-transaction.js';
import { writeValidatedDocument } from '../storage/write/write-validated.js';
import { parseCandidateBody, renderCandidateBody } from './capture-body.js';
import type { CandidateMatch } from './capture-stage.js';

export interface CandidateWriteOutcome {
  memoryId: string;
  isProposal: boolean;
  action: 'created' | 'updated' | 'unchanged';
}

/** Merged records stay bounded; the store read budget is 512 source rows. */
const captureMergeLimits = { maxSourceRefs: 256, maxEvidenceItems: 64 } as const;

/**
 * Merge new evidence/refs into the semantic-match record; keep its identity.
 * The CAS guards the match-time revision AND semanticDigest, so a concurrent
 * update between discovery and merge conflicts instead of being overwritten.
 * Over-capacity merges fail closed with the prior state untouched.
 */
export function mergeCandidateRecord(
  runtime: Runtime,
  scopeInput: string | undefined,
  candidate: MemoryCandidate,
  match: CandidateMatch,
  semanticDigest: string,
  now: string,
  scopeOptions: MemoryScopeOptions = {},
): CandidateWriteOutcome {
  const memoryId = match.memoryId;
  if (memoryId === undefined) {
    throw new StorageFailureError('storage-inconsistent', 'Capture merge target missing identity');
  }
  return withStorageTransaction(
    runtime,
    scopeInput,
    ({ root, db }) => {
      const row = readDocumentRow(db, memoryId);
      if (!row) {
        throw new StorageFailureError(
          'storage-inconsistent',
          `Capture merge target missing: ${memoryId}`,
        );
      }
      // CAS against the match-time identity, never the freshly read revision: a
      // concurrent update between discovery and merge must conflict, not be lost.
      if (row.revision !== match.revision || row.semantic_digest !== match.semanticDigest) {
        throw Object.assign(
          new Error(`Capture merge conflict: ${memoryId} changed since the match`),
          { code: 'conflict' },
        );
      }
      const prior = metadataWithSources(db, row);
      const priorBody = parseCandidateBody(
        parseBodyDocument(readStorageBody(root, row.body_path)).body,
      );
      const details = candidate.details;
      const sourceRefs = canonicalSet([...prior.sourceRefs, ...(details?.sourceRefs ?? [])]);
      const evidence = canonicalSet([...priorBody.evidence, ...(details?.evidence ?? [])]);
      // Over-capacity merges fail closed with the prior state untouched; never
      // silently slice away real evidence or traceability pointers.
      if (
        sourceRefs.length > captureMergeLimits.maxSourceRefs ||
        evidence.length > captureMergeLimits.maxEvidenceItems
      ) {
        throw Object.assign(
          new Error(
            `Capture merge capacity exceeded for ${memoryId}: ` +
              `${sourceRefs.length} sourceRefs / ${evidence.length} evidence items`,
          ),
          { code: 'capacity-blocked' },
        );
      }
      const rationale = details?.rationale ?? priorBody.rationale;
      const application = details?.application ?? priorBody.application;
      const body = renderCandidateBody({
        conclusion: candidate.text,
        ...(rationale === undefined ? {} : { rationale }),
        ...(application === undefined ? {} : { application }),
        evidence,
        sourceRefs,
      });
      const { contentDigest: _contentDigest, revision: _revision, ...baseMetadata } = prior;
      const outcome = writeValidatedDocument(
        root,
        db,
        {
          metadata: { ...baseMetadata, sourceRefs, updatedAt: now, semanticDigest },
          body,
          expectedRevision: match.revision,
          writer: 'project',
        },
        { now },
      );
      if (outcome.status !== 'committed') {
        throw new Error(`Capture write did not commit: ${outcome.reasonCode}`);
      }
      const issues = documentConsistencyIssues(db, root, memoryId);
      if (issues.length > 0) throw new Error(`Capture check failed: ${issues.join('; ')}`);
      return {
        memoryId,
        isProposal: row.status === 'proposed',
        action: outcome.action,
      };
    },
    { scopeOptions },
  );
}
