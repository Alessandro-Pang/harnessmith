/** Exact-record post-write verification for the capture-effectiveness eval.
 * Binds one captured memoryId to the independent read-only `memory list` index
 * so aggregate counts can never mask a missing, duplicated or wrong-status
 * record. Pure functions of CLI JSON; no metrics here.
 */

/** Binding of one captured record to the independent read-only `memory list` index. */
export interface RecordBinding {
  memoryId: string;
  expectedStatus: 'proposed' | 'active';
  list: { documents?: Array<{ path?: unknown; status?: unknown }> } | null;
  listExitCode: number;
}

interface ManagedStatus {
  coreReachable?: { reachable: number; active: number };
  unindexedDocuments?: number;
  profileDimensions?: number;
  documentsByStatus?: Record<string, number>;
}

interface Reachability {
  coreReachable: boolean;
  reasons: string[];
}

/**
 * Verify the exact captured memoryId against the independent read-only document index.
 * The canonical body path is `content/<namespace>/<memoryId>.md`, so the id is matched by
 * path basename, never by aggregate counts. An unreadable list fails closed.
 */
function exactRecordState(record: RecordBinding): { matched: boolean; reasons: string[] } {
  if (record.listExitCode !== 0 || record.list === null) {
    return {
      matched: false,
      reasons: [`independent read-only list for ${record.memoryId} was not measured`],
    };
  }
  const documents = Array.isArray(record.list.documents) ? record.list.documents : [];
  const suffix = `/${record.memoryId}.md`;
  const matches = documents.filter(
    (document) => typeof document?.path === 'string' && document.path.endsWith(suffix),
  );
  if (matches.length === 0) {
    return {
      matched: false,
      reasons: [
        `captured record ${record.memoryId} is absent from the independent read-only index`,
      ],
    };
  }
  if (matches.length > 1) {
    return {
      matched: false,
      reasons: [
        `captured record ${record.memoryId} is duplicated in the independent read-only index`,
      ],
    };
  }
  const status = matches[0]?.status;
  if (status !== record.expectedStatus) {
    return {
      matched: false,
      reasons: [
        `captured record ${record.memoryId} has status ${String(status)}, expected ${record.expectedStatus}`,
      ],
    };
  }
  return { matched: true, reasons: [] };
}

function profileReachability(
  status: ManagedStatus,
  expectedProfileDimensions?: number,
): Reachability {
  const coreReachable = (status.profileDimensions ?? 0) >= (expectedProfileDimensions ?? 1);
  return {
    coreReachable,
    reasons: coreReachable ? [] : ['profile dimension count did not reach the expected write'],
  };
}

function proposalReachability(status: ManagedStatus, record?: RecordBinding): Reachability {
  const unindexed = status.unindexedDocuments ?? 0;
  if (record) {
    const exact = exactRecordState(record);
    const reasons = [...exact.reasons];
    if (exact.matched && unindexed !== 0)
      reasons.push('proposal record is missing from durable status');
    return { coreReachable: exact.matched && unindexed === 0, reasons };
  }
  const coreReachable = (status.documentsByStatus?.proposed ?? 0) >= 1 && unindexed === 0;
  return {
    coreReachable,
    reasons: coreReachable ? [] : ['proposal record is missing from durable status'],
  };
}

function documentReachability(status: ManagedStatus, record?: RecordBinding): Reachability {
  const core = status.coreReachable;
  const unindexed = status.unindexedDocuments ?? 0;
  const aggregateReachable =
    core !== undefined && core.reachable === core.active && unindexed === 0;
  const reasons = aggregateReachable ? [] : ['active written documents are not all Core-reachable'];
  if (record) {
    const exact = exactRecordState(record);
    reasons.push(...exact.reasons);
    return { coreReachable: aggregateReachable && exact.matched, reasons };
  }
  return { coreReachable: aggregateReachable, reasons };
}

/** Core reachability for a managed root, bound to the exact captured record when supplied. */
export function managedCoreReachability(input: {
  target: 'profile' | 'document' | 'proposal';
  status: ManagedStatus;
  expectedProfileDimensions?: number;
  record?: RecordBinding;
}): Reachability {
  if (input.target === 'profile') {
    return profileReachability(input.status, input.expectedProfileDimensions);
  }
  if (input.target === 'proposal') {
    return proposalReachability(input.status, input.record);
  }
  return documentReachability(input.status, input.record);
}
