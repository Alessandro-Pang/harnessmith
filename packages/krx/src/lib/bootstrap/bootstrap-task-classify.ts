import { canonicalPath, sameExistingPath } from '@kyrbis/shared/filesystem/path';
import type { ProjectSnapshot, TaskRecord, TaskSummary } from '../../types.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { maximumMemoryDocumentBytes } from '../memory/core/memory-path.js';
import { assertNoHighConfidenceSecretInValue } from '../security/secret-hygiene.js';
import { taskSummary } from '../task/task-model.js';
import { normalizeTaskRecord } from '../task/task-record.js';

/**
 * Read and classify one central Task ledger candidate within the shared byte
 * budget. Oversized candidates are `unread` (they never consume an active
 * summary slot); foreign checkouts, closed ledgers and active ledgers are
 * counted separately; parse/secret/schema failures are `inconclusive`. Nothing
 * here reads a checkout-local `.agent-docs` fallback.
 */
type CandidateOutcome =
  | { kind: 'unread' }
  | { kind: 'inconclusive'; reason: string }
  | { kind: 'foreign' }
  | { kind: 'closed' }
  | { kind: 'active'; summary: TaskSummary };

interface ClassifiedCandidate {
  outcome: CandidateOutcome;
  bytesRead: number;
  readSucceeded: boolean;
}

const activeStatuses = new Set(['pending', 'in_progress', 'blocked']);

function classifyTaskCandidate(
  candidate: { id: string; path: string; size: number },
  snapshot: ProjectSnapshot,
  activeRoot: string,
  remainingBytes: number,
): ClassifiedCandidate {
  if (candidate.size > remainingBytes) {
    return { outcome: { kind: 'unread' }, bytesRead: 0, readSucceeded: false };
  }
  let parsed: unknown;
  let bytesRead = 0;
  try {
    const read = readBoundedRegularFile(candidate.path, {
      maxBytes: Math.min(maximumMemoryDocumentBytes, remainingBytes),
      subject: 'Task ledger',
    });
    bytesRead = read.bytes;
    parsed = JSON.parse(read.content);
    assertNoHighConfidenceSecretInValue(parsed, 'Task ledger');
  } catch (error) {
    return {
      outcome: {
        kind: 'inconclusive',
        reason: `Task ledger inconclusive (${candidate.id}): ${String(error)}`,
      },
      bytesRead,
      readSucceeded: bytesRead > 0,
    };
  }
  const projectRoot = (parsed as { projectRoot?: unknown }).projectRoot;
  if (typeof projectRoot === 'string' && !sameExistingPath(projectRoot, snapshot.root)) {
    return { outcome: { kind: 'foreign' }, bytesRead, readSucceeded: true };
  }
  let value: TaskRecord;
  try {
    value = normalizeTaskRecord(parsed, candidate.path);
  } catch (error) {
    return {
      outcome: {
        kind: 'inconclusive',
        reason: `Task ledger inconclusive (${candidate.id}): ${String(error)}`,
      },
      bytesRead,
      readSucceeded: true,
    };
  }
  value.projectRoot = activeRoot;
  const summary = taskSummary(value, snapshot);
  if (!activeStatuses.has(summary.status)) {
    return { outcome: { kind: 'closed' }, bytesRead, readSucceeded: true };
  }
  return {
    outcome: { kind: 'active', summary },
    bytesRead,
    readSucceeded: true,
  };
}

export interface TaskTally {
  activeSummaries: TaskSummary[];
  closed: number;
  foreign: number;
  unread: number;
  ledgersRead: number;
  ledgerBytesRead: number;
  inconclusive: boolean;
}

/**
 * Classify every discovered candidate within the hard shared byte budget.
 * Active ledgers are collected in full; the caller applies the active-summary
 * cap. Closed/foreign/oversized candidates never consume active summary slots.
 */
export function tallyTaskCandidates(
  candidates: Array<{ id: string; path: string; size: number }>,
  snapshot: ProjectSnapshot,
  byteLimit: number,
  reasons: string[],
): TaskTally {
  const activeRoot = canonicalPath(snapshot.root);
  const activeSummaries: TaskSummary[] = [];
  let closed = 0;
  let foreign = 0;
  let unread = 0;
  let ledgersRead = 0;
  let ledgerBytesRead = 0;
  let inconclusive = false;
  for (const candidate of candidates) {
    const { outcome, bytesRead, readSucceeded } = classifyTaskCandidate(
      candidate,
      snapshot,
      activeRoot,
      byteLimit - ledgerBytesRead,
    );
    if (readSucceeded) ledgersRead += 1;
    ledgerBytesRead += bytesRead;
    switch (outcome.kind) {
      case 'unread':
        unread += 1;
        break;
      case 'inconclusive':
        inconclusive = true;
        reasons.push(outcome.reason);
        break;
      case 'foreign':
        foreign += 1;
        break;
      case 'closed':
        closed += 1;
        break;
      case 'active':
        activeSummaries.push(outcome.summary);
        break;
    }
  }
  return { activeSummaries, closed, foreign, unread, ledgersRead, ledgerBytesRead, inconclusive };
}
