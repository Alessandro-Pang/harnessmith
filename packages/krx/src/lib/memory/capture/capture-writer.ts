import type { Runtime } from '../../../types.js';
import type { MemoryCandidate } from '../input/memory-candidate-discovery.js';
import { reconcileProfileEntry } from '../profile/profile-store.js';
import { emptyRelevance } from '../storage/memory-digest.js';
import { documentBodyPath, type MemoryNamespace, newMemoryId } from '../storage/memory-identity.js';
import { documentConsistencyIssues } from '../storage/storage-body.js';
import { withStorageTransaction } from '../storage/storage-transaction.js';
import type { FaultInjector } from '../storage/write/write-journal.js';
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
 */
export function writeCandidateRecord(
  runtime: Runtime,
  scopeInput: string,
  candidate: MemoryCandidate,
  namespace: MemoryNamespace,
  semanticDigest: string,
  now: string,
  fault?: FaultInjector,
): CandidateWriteOutcome {
  const isProposal =
    candidate.kind === 'finding' ||
    candidate.kind === 'experience' ||
    (candidate.kind === 'input' && candidate.retention === 'durable');
  const sourceRefs = candidate.structuredSourceRefs ?? [`capture:${now.slice(0, 10)}`];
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
          sourceRefs,
          createdAt: now,
          updatedAt: now,
          bodyPath,
          semanticDigest,
        },
        body: candidateBody(candidate),
      },
      { now, ...(fault === undefined ? {} : { fault }) },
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
