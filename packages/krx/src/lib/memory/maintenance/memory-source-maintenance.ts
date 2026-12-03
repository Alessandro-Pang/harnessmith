import type { SqliteConnection } from '../storage/driver/contracts.js';
import type { MemoryNamespace } from '../storage/memory-identity.js';
import { boundedAll, countRows, storageQueryRowLimit } from '../storage/storage-db.js';
import type { DocumentRow } from '../storage/storage-rows.js';
import {
  resolveSourceAnchorBudget,
  type SourceAnchorBudget,
} from '../verification/source-anchors.js';
import {
  assessDocumentVerification,
  type VerificationAssessment,
  type VerificationIdentity,
} from '../verification/source-verification.js';
import type { SourceVerificationRecord } from '../verification/verification-record.js';
import { readVerificationRecord } from '../verification/verification-store.js';

/**
 * Source-verification maintenance (WP4 T04-02). Report-only: drift produces
 * review candidates with stable reasonCodes (source-changed, content-changed,
 * source-refs-changed, source-missing, workspace-changed, …) and never judges
 * a document wrong, deletes it or rewrites it. Corroboration is a separate
 * explicit operation that only accumulates independent sources.
 */
type SourceMaintenanceAction = 'reverify' | 'inspect-source';

interface SourceMaintenanceCandidate {
  id: string;
  memoryId: string;
  namespace: MemoryNamespace;
  category: 'source-verification';
  reasonCode: string;
  outcome: 'proposed' | 'inconclusive';
  suggestedAction: SourceMaintenanceAction;
  risk: 'low' | 'medium' | 'high';
  evidence: string[];
}

export interface SourceMaintenanceReport {
  version: 1;
  mode: 'report-only';
  root: string;
  totalDocuments: number;
  assessed: number;
  truncated: boolean;
  bytesRead: number;
  mutation: { status: 'unchanged'; reasonCode: 'report-only' };
  candidates: SourceMaintenanceCandidate[];
  summary: {
    totalCandidates: number;
    byReasonCode: Record<string, number>;
    byOutcome: Record<string, number>;
  };
}

export interface SourceMaintenanceInput {
  stateRoot: string;
  root: string;
  db: SqliteConnection;
  namespace: MemoryNamespace;
  identity: VerificationIdentity;
  projectRoot: string | null;
  limit?: number;
  budget?: Partial<SourceAnchorBudget>;
  /** Shared external-read byte budget across the whole report. */
  maxTotalBytes?: number;
}

const defaultReportByteBudget = 32 * 1024 * 1024;

function candidate(
  namespace: MemoryNamespace,
  memoryId: string,
  reasonCode: string,
  outcome: 'proposed' | 'inconclusive',
  suggestedAction: SourceMaintenanceAction,
  risk: 'low' | 'medium' | 'high',
  evidence: string[],
): SourceMaintenanceCandidate {
  return {
    id: `source-verification:${reasonCode}:${memoryId}`,
    memoryId,
    namespace,
    category: 'source-verification',
    reasonCode,
    outcome,
    suggestedAction,
    risk,
    evidence,
  };
}

function assessmentCandidates(
  namespace: MemoryNamespace,
  row: DocumentRow,
  assessment: VerificationAssessment,
): SourceMaintenanceCandidate[] {
  const evidence = [
    `state:${assessment.state}`,
    ...assessment.issues.map((issue) => `${issue.reasonCode}:${issue.ref}`),
  ];
  if (assessment.drift || assessment.issues.length > 0) {
    const sourceIssue = assessment.reasonCode.startsWith('source-');
    return [
      candidate(
        namespace,
        row.memory_id,
        assessment.reasonCode,
        assessment.issues.length > 0 ? 'inconclusive' : 'proposed',
        sourceIssue ? 'inspect-source' : 'reverify',
        assessment.reasonCode === 'source-missing' ? 'high' : 'medium',
        evidence,
      ),
    ];
  }
  if (
    assessment.reasonCode === 'content-unreadable' ||
    assessment.reasonCode === 'storage-inconsistent'
  ) {
    return [
      candidate(
        namespace,
        row.memory_id,
        assessment.reasonCode,
        'inconclusive',
        'reverify',
        'high',
        evidence,
      ),
    ];
  }
  if (
    assessment.reasonCode === 'no-anchors' &&
    row.kind === 'distilled' &&
    (row.type === 'finding' || row.type === 'experience')
  ) {
    return [
      candidate(namespace, row.memory_id, 'no-anchors', 'proposed', 'reverify', 'medium', evidence),
    ];
  }
  return [];
}

function assessRow(
  input: SourceMaintenanceInput,
  row: DocumentRow,
  budget: SourceAnchorBudget,
  remainingBytes: number,
): { candidates: SourceMaintenanceCandidate[]; bytesRead: number } {
  let record: SourceVerificationRecord | null;
  try {
    record = readVerificationRecord(input.stateRoot, input.namespace, row.memory_id);
  } catch {
    return {
      candidates: [
        candidate(
          input.namespace,
          row.memory_id,
          'verification-record-unreadable',
          'inconclusive',
          'reverify',
          'high',
          ['verification-record-unreadable'],
        ),
      ],
      bytesRead: 0,
    };
  }
  const assessment = assessDocumentVerification({
    stateRoot: input.stateRoot,
    root: input.root,
    db: input.db,
    memoryId: row.memory_id,
    namespace: input.namespace,
    identity: input.identity,
    projectRoot: input.projectRoot,
    record,
    budget: { ...budget, maxTotalBytes: Math.min(budget.maxTotalBytes, remainingBytes) },
  });
  return {
    candidates: assessmentCandidates(input.namespace, row, assessment),
    bytesRead: assessment.bytesRead,
  };
}

export function sourceMaintenanceReport(input: SourceMaintenanceInput): SourceMaintenanceReport {
  const limit = input.limit ?? storageQueryRowLimit;
  if (!Number.isInteger(limit) || limit < 1 || limit > storageQueryRowLimit) {
    throw new Error(`Invalid source maintenance limit: ${limit}`);
  }
  const budget = resolveSourceAnchorBudget(input.budget);
  const totalDocuments = countRows(input.db, 'memory_documents');
  const rows = boundedAll<DocumentRow>(
    input.db,
    'SELECT * FROM memory_documents ORDER BY memory_id LIMIT ?',
    [limit],
    limit,
  );
  const candidates: SourceMaintenanceCandidate[] = [];
  let remainingBytes = input.maxTotalBytes ?? defaultReportByteBudget;
  let bytesRead = 0;
  let assessed = 0;
  let truncated = false;
  for (const row of rows) {
    if (remainingBytes <= 0) {
      truncated = true;
      break;
    }
    const result = assessRow(input, row, budget, remainingBytes);
    assessed += 1;
    bytesRead += result.bytesRead;
    remainingBytes -= result.bytesRead;
    candidates.push(...result.candidates);
  }
  candidates.sort((left, right) => left.id.localeCompare(right.id));
  const count = (field: 'reasonCode' | 'outcome') =>
    Object.fromEntries(
      [...new Set(candidates.map((item) => item[field]))]
        .sort()
        .map((value) => [value, candidates.filter((item) => item[field] === value).length]),
    );
  return {
    version: 1,
    mode: 'report-only',
    root: input.root,
    totalDocuments,
    assessed,
    truncated: truncated || assessed < totalDocuments,
    bytesRead,
    mutation: { status: 'unchanged', reasonCode: 'report-only' },
    candidates,
    summary: {
      totalCandidates: candidates.length,
      byReasonCode: count('reasonCode'),
      byOutcome: count('outcome'),
    },
  };
}
