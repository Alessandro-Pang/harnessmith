import type { Runtime } from '../../../types.js';
import type { MemoryCandidate } from '../input/memory-candidate-discovery.js';
import { reconcileProfileEntry } from '../profile/profile-store.js';
import { emptyRelevance } from '../storage/memory-digest.js';
import { documentBodyPath, type MemoryNamespace, newMemoryId } from '../storage/memory-identity.js';
import { documentConsistencyIssues } from '../storage/storage-body.js';
import { withStorageTransaction } from '../storage/storage-transaction.js';
import { writeValidatedDocument } from '../storage/write/write-validated.js';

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
        evidence: 'explicit',
        confidence: 'high',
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

export interface CandidateWriteOutcome {
  memoryId: string;
  isProposal: boolean;
}

/**
 * Write one eligible project candidate through the phased storage writer.
 * Findings/experiences stay proposal-first; inputs become active records.
 */
export function writeCandidateRecord(
  runtime: Runtime,
  scopeInput: string,
  candidate: MemoryCandidate,
  namespace: MemoryNamespace,
  semanticDigest: string,
  now: string,
): CandidateWriteOutcome {
  const isProposal = candidate.kind === 'finding' || candidate.kind === 'experience';
  const memoryId = newMemoryId();
  const bodyPath = documentBodyPath(namespace, memoryId);
  const written = withStorageTransaction(runtime, scopeInput, ({ root, db }) => {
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
          kind: candidate.kind === 'input' ? 'input' : 'working',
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
          sourceRefs: [`capture:${now.slice(0, 10)}`],
          createdAt: now,
          updatedAt: now,
          bodyPath,
          semanticDigest,
        },
        body: `${candidate.text}\n`,
      },
      { now },
    );
    if (outcome.status !== 'committed') {
      throw new Error(`Capture write did not commit: ${outcome.reasonCode}`);
    }
    const issues = documentConsistencyIssues(db, root, memoryId);
    if (issues.length > 0) throw new Error(`Capture check failed: ${issues.join('; ')}`);
    return outcome;
  });
  return { memoryId: written.memoryId, isProposal };
}
