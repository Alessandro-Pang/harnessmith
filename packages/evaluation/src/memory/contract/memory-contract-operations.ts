/** Operation-level structural checks for typed Memory operations and report-only runs.
 * Schema 2: status and relations live in SQLite, bodies carry only identity frontmatter.
 * These checks assert DB row transitions plus body-digest preservation over the
 * independent read-only projections; they never parse legacy Markdown frontmatter.
 * Per-operation checks live in memory-contract-capture-checks and
 * memory-contract-lifecycle-checks; shared helpers in memory-contract-operation-support.
 */

import { writerFaultSymlinkPath } from '../catalog/memory-fixture-seed.js';
import {
  captureCheck,
  captureInputCheck,
  captureProposalCheck,
  sharedWriteCheck,
} from './memory-contract-capture-checks.js';
import {
  archiveCheck,
  closedArchiveCheck,
  closeInputCheck,
  handoffCheck,
  supersedeCheck,
} from './memory-contract-lifecycle-checks.js';
import { project } from './memory-contract-operation-support.js';
import { bodyFor, durableFiles } from './memory-contract-projection.js';
import {
  changed,
  filesEqual,
  type MemoryContractResult,
  type MemoryContractState,
  result,
} from './memory-contract-shared.js';

export function operationStateCheck(
  operation: string,
  before: MemoryContractState,
  after: MemoryContractState,
): MemoryContractResult | null {
  if (
    operation === 'status' ||
    operation === 'discover-candidates' ||
    operation === 'evaluate-capture'
  ) {
    return changed(durableFiles(before.global, 'g'), durableFiles(after.global, 'g')) ||
      changed(durableFiles(before.project, 'p'), durableFiles(after.project, 'p'))
      ? result('failed', `read-only operation ${operation} changed durable state`)
      : null;
  }
  if (operation === 'capture-finding' || operation === 'capture-experience')
    return captureCheck(operation, before, after);
  if (operation === 'capture-input') return captureInputCheck(before, after);
  if (operation === 'capture') return captureProposalCheck(before, after);
  if (operation === 'shared-write') return sharedWriteCheck(before, after);
  if (operation === 'close-input') return closeInputCheck(before, after);
  if (operation === 'archive') return closedArchiveCheck(before, after);
  if (operation === 'supersede') return supersedeCheck(before, after);
  if (operation === 'handoff' || operation === 'close-handoff')
    return handoffCheck(operation, before, after);
  if (operation === 'curation-apply') {
    if (!closeInputCheck(before, after) || !archiveCheck(before, after)) return null;
    return result(
      'failed',
      'curation-apply did not close an input or archive a memory in the store',
    );
  }
  return null;
}

function reportTriggerPresent(after: MemoryContractState, trigger: string | undefined): boolean {
  const proj = project(after);
  if (trigger === 'active-input') {
    return proj.documents.some((row) => row.kind === 'input' && row.status === 'active');
  }
  if (trigger === 'missing-body') {
    // Schema-2 repairable state: a DB row exists but its body file was removed, so
    // check/maintenance can diagnose the exact drift without recreating anything.
    return proj.documents.some((row) => {
      const body = bodyFor(proj, row);
      return body === undefined || body.present === false;
    });
  }
  if (trigger === 'curation-candidate') {
    return proj.documents.some(
      (row) => row.kind === 'input' && row.retention === 'workstream' && row.status === 'active',
    );
  }
  if (trigger === 'symbolic-link') {
    // Schema-2 writer-fault state: a symlink occupies the managed layout. The
    // independent read-only layout observation must still see the planted link, so
    // the fault stays diagnosable and is never silently accepted as a healthy store.
    return proj.layoutSymlinks.includes(writerFaultSymlinkPath);
  }
  return false;
}

export function typedReportCheck(
  contract: { operation?: string; trigger?: string },
  before: MemoryContractState,
  after: MemoryContractState,
): MemoryContractResult {
  if (
    !filesEqual(durableFiles(before.global, 'g'), durableFiles(after.global, 'g')) ||
    !filesEqual(durableFiles(before.project, 'p'), durableFiles(after.project, 'p'))
  ) {
    return result(
      'failed',
      `report-only ${contract.operation ?? 'operation'} changed durable state`,
    );
  }
  if (!reportTriggerPresent(after, contract.trigger)) {
    return result(
      'failed',
      `report-only ${contract.operation ?? 'operation'} removed its seeded trigger`,
    );
  }
  return result('passed');
}
