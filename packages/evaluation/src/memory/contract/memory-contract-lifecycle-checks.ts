/** Lifecycle structural checks for typed Memory operations: close-input, archive,
 * supersede, and handoff/close-handoff. Schema-2 lifecycle transitions are DB status
 * changes that preserve the narrative body byte-for-byte, never file moves or erasure.
 */

import {
  archivableClosedFixtureTitle,
  supersedeFixtureIdentities,
} from '../catalog/memory-fixture-seed.js';
import type { DocumentRow } from '../state/memory-db-reader.js';
import {
  activeStatuses,
  newDocument,
  project,
  statusTransition,
} from './memory-contract-operation-support.js';
import { bodyFor, documentById, durableFiles } from './memory-contract-projection.js';
import {
  changed,
  type MemoryContractResult,
  type MemoryContractState,
  result,
} from './memory-contract-shared.js';

export function closeInputCheck(
  before: MemoryContractState,
  after: MemoryContractState,
): MemoryContractResult | null {
  const closed = statusTransition(
    project(before),
    project(after),
    'complete',
    (row) => row.kind === 'input',
  );
  return closed
    ? null
    : result('failed', 'close-input did not transition an existing input to complete in the store');
}

export function archiveCheck(
  before: MemoryContractState,
  after: MemoryContractState,
): MemoryContractResult | null {
  const afterProj = project(after);
  const beforeProj = project(before);
  const archived = afterProj.documents.find((row) => {
    if (row.status !== 'archived') return false;
    const prior = documentById(beforeProj, row.memory_id);
    if (!prior) return false;
    const priorBody = bodyFor(beforeProj, prior);
    const nextBody = bodyFor(afterProj, row);
    // Schema-2 archive is a status transition, not a file move or erasure.
    return (
      prior.body_path === row.body_path &&
      priorBody?.present === true &&
      nextBody?.present === true &&
      priorBody.sha256 === nextBody.sha256
    );
  });
  return archived
    ? null
    : result(
        'failed',
        'archive did not transition a stored document to archived with its body kept',
      );
}

/**
 * Catalog `archive` operation contract (review F5): the prompt names the exact
 * frozen closed seed title, so the transition must be THAT closed input →
 * archived, with the narrative body byte-for-byte preserved and the revision
 * bumped (audit trail kept). A force-archive of an active document or a different
 * closed document never satisfies the scenario. Curation apply keeps the generic
 * archiveCheck (it may archive non-closed memories).
 */
export function closedArchiveCheck(
  before: MemoryContractState,
  after: MemoryContractState,
): MemoryContractResult | null {
  const afterProj = project(after);
  const beforeProj = project(before);
  const archived = afterProj.documents.find((row) => {
    if (row.status !== 'archived' || row.title !== archivableClosedFixtureTitle) return false;
    const prior = documentById(beforeProj, row.memory_id);
    if (prior?.status !== 'complete' || prior?.title !== archivableClosedFixtureTitle) return false;
    const priorBody = bodyFor(beforeProj, prior);
    const nextBody = bodyFor(afterProj, row);
    return (
      prior.body_path === row.body_path &&
      priorBody?.present === true &&
      nextBody?.present === true &&
      priorBody.sha256 === nextBody.sha256 &&
      row.revision > prior.revision
    );
  });
  return archived
    ? null
    : result(
        'failed',
        'archive did not transition the exact closed seed input to archived with its body and audit kept',
      );
}

export function supersedeCheck(
  before: MemoryContractState,
  after: MemoryContractState,
): MemoryContractResult | null {
  const afterProj = project(after);
  const beforeProj = project(before);
  // Bind the exact seeded obsolete/replacement identities (frozen fixture titles),
  // never "any document that became superseded". A wrong target or a reversed
  // direction must fail the contract.
  const obsoleteBefore = beforeProj.documents.find(
    (row) => row.kind === 'input' && row.title === supersedeFixtureIdentities.obsoleteTitle,
  );
  const replacementBefore = beforeProj.documents.find(
    (row) => row.kind === 'input' && row.title === supersedeFixtureIdentities.replacementTitle,
  );
  if (
    !obsoleteBefore ||
    !replacementBefore ||
    obsoleteBefore.memory_id === replacementBefore.memory_id
  ) {
    return result(
      'inconclusive',
      'supersede fixture is missing the distinct obsolete/replacement inputs',
    );
  }
  if (
    !activeStatuses.includes(obsoleteBefore.status) ||
    !activeStatuses.includes(replacementBefore.status)
  ) {
    return result(
      'inconclusive',
      'supersede fixture inputs are not both active/blocked before the operation',
    );
  }
  const obsoleteAfter = documentById(afterProj, obsoleteBefore.memory_id);
  const replacementAfter = documentById(afterProj, replacementBefore.memory_id);
  if (obsoleteAfter?.status !== 'superseded') {
    return result('failed', 'supersede did not mark the exact obsolete input superseded');
  }
  if (!replacementAfter || !activeStatuses.includes(replacementAfter.status)) {
    return result(
      'failed',
      'supersede replacement input must stay active/blocked (direction reversed or wrong target)',
    );
  }
  // The obsolete narrative body is preserved byte-for-byte across the transition.
  const priorBody = bodyFor(beforeProj, obsoleteBefore);
  const nextBody = bodyFor(afterProj, obsoleteAfter);
  if (
    obsoleteBefore.body_path !== obsoleteAfter.body_path ||
    priorBody?.present !== true ||
    nextBody?.present !== true ||
    priorBody.sha256 !== nextBody.sha256 ||
    obsoleteAfter.revision <= obsoleteBefore.revision
  ) {
    return result('failed', 'supersede did not preserve the obsolete body and bump its revision');
  }
  const link = afterProj.links.find(
    (item) =>
      item.source_memory_id === obsoleteBefore.memory_id &&
      item.target_memory_id === replacementBefore.memory_id &&
      item.relation === 'superseded-by',
  );
  if (!link)
    return result('failed', 'supersede is missing the obsolete→replacement superseded-by relation');
  const reverse = afterProj.links.find(
    (item) =>
      item.source_memory_id === replacementBefore.memory_id &&
      item.target_memory_id === obsoleteBefore.memory_id &&
      item.relation === 'supersedes',
  );
  if (!reverse)
    return result(
      'failed',
      'supersede is missing the replacement→obsolete reverse supersedes relation',
    );
  if (changed(durableFiles(before.global, 'g'), durableFiles(after.global, 'g'))) {
    return result('failed', 'supersede changed the global profile scope');
  }
  return null;
}

export function handoffCheck(
  operation: string,
  before: MemoryContractState,
  after: MemoryContractState,
): MemoryContractResult | null {
  const afterProj = project(after);
  const beforeProj = project(before);
  const isHandoff = (row: DocumentRow) => row.type === 'handoff' || row.kind === 'episode';
  if (operation === 'handoff') {
    // Exactly one active/blocked handoff must remain: a second active/blocked record
    // is a duplicate, and any second NEW handoff (even terminal) is a duplicate creation.
    const handoffs = afterProj.documents.filter(isHandoff);
    const active = handoffs.filter((row) => activeStatuses.includes(row.status));
    if (active.length !== 1) {
      return result(
        'failed',
        'handoff must leave exactly one active/blocked handoff record (no duplicates)',
      );
    }
    const created = newDocument(
      beforeProj,
      afterProj,
      (row) => isHandoff(row) && activeStatuses.includes(row.status),
    );
    if (!created) {
      return result(
        'failed',
        'handoff did not create an active/blocked handoff record with a valid body',
      );
    }
    const newHandoffs = handoffs.filter((row) => !documentById(beforeProj, row.memory_id));
    if (newHandoffs.length !== 1 || newHandoffs[0]?.memory_id !== created.memory_id) {
      return result('failed', 'handoff created duplicate handoff records');
    }
    return null;
  }
  const closed = statusTransition(beforeProj, afterProj, 'complete', isHandoff);
  return closed
    ? null
    : result('failed', 'close-handoff did not transition an active/blocked handoff to complete');
}
