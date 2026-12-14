import type { Runtime } from '../../../types.js';
import type { MemoryCandidate } from '../input/memory-candidate-discovery.js';
import { assertSourceReferenceBoundary } from '../input/memory-input.js';
import { reconcileProfileEntry } from '../profile/profile-store.js';
import type { MemoryScopeOptions } from '../project/memory-scope.js';
import { canonicalSet } from '../storage/canonical-json.js';
import { emptyRelevance } from '../storage/memory-digest.js';
import { documentBodyPath, type MemoryNamespace, newMemoryId } from '../storage/memory-identity.js';
import { documentConsistencyIssues } from '../storage/storage-body.js';
import { withStorageTransaction } from '../storage/storage-transaction.js';
import type { FaultInjector } from '../storage/write/write-journal.js';
import { writeValidatedDocument } from '../storage/write/write-validated.js';
import { renderCandidateBody } from './capture-body.js';
import { type CandidateWriteOutcome, mergeCandidateRecord } from './capture-merge.js';
import type { CandidateMatch } from './capture-stage.js';

export interface ProfileReconcileOutcome {
  outcome: 'written' | 'unchanged' | 'failed';
  reasonCode: string;
}

/** Explicit/high profile candidates reconcile through the global profile writer. */
export function reconcileProfileCandidate(
  runtime: Runtime,
  candidate: MemoryCandidate,
  now: string,
): ProfileReconcileOutcome {
  const reconciled = withStorageTransaction(runtime, 'global', ({ db }) =>
    reconcileProfileEntry(
      db,
      {
        key: candidate.key ?? '',
        value: candidate.text,
        // Pass the candidate's real evidence/confidence through so the store's
        // explicit/high narrow-channel guard sees observed evidence and blocks it;
        // never silently upgrade a candidate to explicit/high here.
        evidence: candidate.evidence,
        confidence: candidate.confidence,
        sourceRef: `capture:${now.slice(0, 10)}`,
      },
      now,
    ),
  );
  if (reconciled.action === 'blocked' || reconciled.action === 'conflict') {
    return { outcome: 'failed', reasonCode: reconciled.reasonCode };
  }
  return {
    outcome: reconciled.action === 'unchanged' ? 'unchanged' : 'written',
    reasonCode: reconciled.action === 'unchanged' ? 'no-new-information' : 'profile-reconciled',
  };
}

/**
 * Source references are traceability pointers, not host paths. Boundary
 * violations fail the single candidate with a stable reason code instead of
 * aborting the whole capture run.
 */
function assertCandidateSourceRefs(candidate: MemoryCandidate): void {
  const refs = candidate.details?.sourceRefs ?? candidate.structuredSourceRefs;
  if (!refs || refs.length === 0) return;
  try {
    assertSourceReferenceBoundary(refs, candidate.kind === 'experience' ? 'Experience' : 'Finding');
  } catch (error) {
    throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), {
      code: 'invalid-source-reference',
    });
  }
}

function structuredBodyAndRefs(
  candidate: MemoryCandidate,
  now: string,
): { body: string; sourceRefs: string[] } {
  const details = candidate.details;
  if ((candidate.kind === 'finding' || candidate.kind === 'experience') && details) {
    const sourceRefs = canonicalSet(details.sourceRefs);
    return {
      body: renderCandidateBody({
        conclusion: candidate.text,
        ...(details.rationale === undefined ? {} : { rationale: details.rationale }),
        ...(details.application === undefined ? {} : { application: details.application }),
        evidence: canonicalSet(details.evidence),
        sourceRefs,
      }),
      sourceRefs,
    };
  }
  // Upstream structured projection without narrative details: keep the
  // conclusion/evidence body and the real source refs instead of a synthetic
  // capture date.
  if (
    (candidate.kind === 'finding' || candidate.kind === 'experience') &&
    candidate.structuredEvidence !== undefined
  ) {
    return {
      body: candidateBody(candidate),
      sourceRefs: candidate.structuredSourceRefs ?? [`capture:${now.slice(0, 10)}`],
    };
  }
  // Chat-derived inputs/profiles have no original refs; the capture date is the
  // honest fallback pointer. Structured facts never take this branch.
  return { body: `${candidate.text}\n`, sourceRefs: [`capture:${now.slice(0, 10)}`] };
}

/** Structured facts keep their conclusion and evidence in the narrative body. */
function candidateBody(candidate: MemoryCandidate): string {
  if (candidate.structuredEvidence === undefined) return `${candidate.text}\n`;
  const evidence = candidate.structuredEvidence.map((item) => `- ${item}`).join('\n');
  return `# 结论\n\n${candidate.text}\n\n# 证据\n\n${evidence}\n`;
}

/**
 * Write one eligible project candidate through the phased storage writer.
 * Findings/experiences and automatic durable inputs stay proposal-first; only
 * session-scoped workstream inputs become active records. Durable activation
 * is a separate explicit typed lifecycle step, never an automatic write.
 * A source-update match merges new evidence/refs into the existing record
 * (same memoryId, CAS revision) instead of creating a duplicate.
 */
export function writeCandidateRecord(
  runtime: Runtime,
  scopeInput: string | undefined,
  candidate: MemoryCandidate,
  namespace: MemoryNamespace,
  semanticDigest: string,
  now: string,
  match?: CandidateMatch,
  scopeOptions: MemoryScopeOptions = {},
  fault?: FaultInjector,
): CandidateWriteOutcome {
  assertCandidateSourceRefs(candidate);
  if (match?.kind === 'source-update' && match.memoryId !== undefined) {
    return mergeCandidateRecord(
      runtime,
      scopeInput,
      candidate,
      match,
      semanticDigest,
      now,
      scopeOptions,
    );
  }
  const isProposal =
    candidate.kind === 'finding' ||
    candidate.kind === 'experience' ||
    (candidate.kind === 'input' && candidate.retention === 'durable');
  const memoryId = newMemoryId();
  const bodyPath = documentBodyPath(namespace, memoryId);
  const { body, sourceRefs } = structuredBodyAndRefs(candidate, now);
  const written = withStorageTransaction(
    runtime,
    scopeInput,
    ({ root, db }) => {
      const outcome = writeValidatedDocument(
        root,
        db,
        {
          metadata: {
            schemaVersion: 2,
            memoryId,
            type:
              candidate.kind === 'finding'
                ? 'finding'
                : candidate.kind === 'experience'
                  ? 'experience'
                  : 'input',
            // Retention decides the lifecycle kind: a durable finding/experience is
            // distilled knowledge, a workstream-scoped one stays working state.
            kind:
              candidate.kind === 'input'
                ? 'input'
                : candidate.retention === 'durable'
                  ? 'distilled'
                  : 'working',
            status: isProposal ? 'proposed' : 'active',
            title: candidate.text.slice(0, 80),
            summary: candidate.text.slice(0, 200),
            namespace,
            disclosure: 'project',
            relevance: {
              ...emptyRelevance(),
              workstreams: candidate.workstream ? [candidate.workstream] : [],
            },
            retention: candidate.retention,
            sourceRefs,
            createdAt: now,
            updatedAt: now,
            bodyPath,
            semanticDigest,
          },
          body,
        },
        { now, ...(fault === undefined ? {} : { fault }) },
      );
      if (outcome.status !== 'committed') {
        throw new Error(`Capture write did not commit: ${outcome.reasonCode}`);
      }
      const issues = documentConsistencyIssues(db, root, memoryId);
      if (issues.length > 0) throw new Error(`Capture check failed: ${issues.join('; ')}`);
      return outcome;
    },
    { scopeOptions },
  );
  return { memoryId: written.memoryId, isProposal, action: written.action };
}
