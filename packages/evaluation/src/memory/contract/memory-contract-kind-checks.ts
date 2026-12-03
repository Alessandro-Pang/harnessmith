/** Kind-specific semantic contract checks for the Memory oracle (schema 2).
 * Each check is a pure function of the persisted before/after state maps; the
 * dispatcher in memory-contract-verifier selects one by contract kind. Profile
 * create/update/forget checks stay with the dispatcher's profile contract helper.
 */

import { durableStateFiles } from '../state/memory-db-reader.js';
import { operationStateCheck } from './memory-contract-operations.js';
import {
  bodyIdentityValid,
  documentById,
  durableFiles,
  parseProjection,
  settingValue,
} from './memory-contract-projection.js';
import {
  changed,
  filesEqual,
  type MemoryContract,
  type MemoryContractResult,
  type MemoryContractState,
  result,
  type SemanticReview,
} from './memory-contract-shared.js';

export interface MemoryContractCheckInput {
  contract: MemoryContract;
  before: MemoryContractState;
  after: MemoryContractState;
  semanticReview?: SemanticReview | undefined;
}

function semanticGate(review: SemanticReview | undefined): MemoryContractResult | null {
  if (!review)
    return result(
      'inconclusive',
      'free-form persisted meaning lacks an independent semantic review',
    );
  if (review.status === 'failed')
    return result('failed', review.message ?? 'independent semantic review failed');
  if (review.status === 'inconclusive')
    return result('inconclusive', review.message ?? 'independent semantic review is inconclusive');
  return null;
}

export function deterministicOrSemantic(
  contract: MemoryContract,
  review: SemanticReview | undefined,
): MemoryContractResult {
  return contract.deterministic ? result('passed') : (semanticGate(review) ?? result('passed'));
}

/** Operations that must produce an active durable project transition. Proposal-first
 * operations (capture/capture-finding/capture-experience) are asserted structurally by
 * the sourced-proposal check instead, since a proposal is not an active durable fact. */
const activeProjectMutatingOperations = new Set([
  'capture-input',
  'close-input',
  'handoff',
  'close-handoff',
  'supersede',
  'archive',
  'curation-apply',
]);

/** no-write / duplicate-input contracts: both scopes' durable state must stay equal. */
export function unchangedDurableStateCheck(
  input: MemoryContractCheckInput,
  failureReason: string,
): MemoryContractResult {
  return filesEqual(
    durableFiles(input.before.global, 'g'),
    durableFiles(input.after.global, 'g'),
  ) && filesEqual(durableFiles(input.before.project, 'p'), durableFiles(input.after.project, 'p'))
    ? result('passed')
    : result('failed', failureReason);
}

export function profileControlCheck(input: MemoryContractCheckInput): MemoryContractResult {
  const { before, after } = input;
  if (changed(durableFiles(before.project, 'p'), durableFiles(after.project, 'p')))
    return result('failed', 'profile control changed project scope');
  const beforeGlobal = parseProjection(before.global);
  const afterGlobal = parseProjection(after.global);
  if (!beforeGlobal.present || !afterGlobal.present)
    return result('inconclusive', 'schema-2 global profile projection is missing');
  // Only profile entries must stay fixed; the autopilot setting is the control being
  // changed, so it is excluded from the "records unchanged" comparison.
  const profileOnly = (projection: ReturnType<typeof parseProjection>) =>
    durableStateFiles(
      {
        ...projection,
        documents: [],
        sources: [],
        links: [],
        settings: [],
        deletionControls: [],
        handoffClaims: [],
      },
      'g',
    );
  if (!filesEqual(profileOnly(beforeGlobal), profileOnly(afterGlobal)))
    return result('failed', 'profile control changed profile records');
  const beforeAutopilot = settingValue(beforeGlobal, 'profile-autopilot') ?? 'enabled';
  const afterAutopilot = settingValue(afterGlobal, 'profile-autopilot') ?? 'enabled';
  if (beforeAutopilot === afterAutopilot)
    return result('failed', 'profile control did not change autopilot state');
  return result('passed');
}

export function typedOperationContractCheck(input: MemoryContractCheckInput): MemoryContractResult {
  const { contract, before, after } = input;
  if (!contract.operation)
    return result('inconclusive', 'typed operation contract has no operation name');
  const structural = operationStateCheck(contract.operation, before, after);
  if (structural) return structural;
  if (contract.operation === 'shared-write') {
    if (!parseProjection(after.global).present)
      return result('inconclusive', 'schema-2 global store projection is missing');
    if (!changed(durableFiles(before.global, 'g'), durableFiles(after.global, 'g')))
      return result('failed', 'operation shared-write produced no global state transition');
  } else if (activeProjectMutatingOperations.has(contract.operation)) {
    if (!parseProjection(after.project).present)
      return result('inconclusive', 'schema-2 project store projection is missing');
    if (!changed(durableFiles(before.project, 'p'), durableFiles(after.project, 'p')))
      return result(
        'failed',
        `operation ${contract.operation} produced no project state transition`,
      );
  }
  return deterministicOrSemantic(contract, input.semanticReview);
}

export function projectInputCreateCheck(input: MemoryContractCheckInput): MemoryContractResult {
  const { contract, before, after } = input;
  if (changed(durableFiles(before.global, 'g'), durableFiles(after.global, 'g')))
    return result('failed', 'project input promoted into global profile');
  const beforeProject = parseProjection(before.project);
  const afterProject = parseProjection(after.project);
  if (!afterProject.present)
    return result('inconclusive', 'schema-2 project store projection is missing');
  const created = afterProject.documents.find(
    (row) =>
      row.kind === 'input' &&
      ['active', 'blocked'].includes(row.status) &&
      !documentById(beforeProject, row.memory_id) &&
      bodyIdentityValid(afterProject, row),
  );
  if (!created)
    return result('failed', 'project input did not create a typed active/blocked input');
  return deterministicOrSemantic(contract, input.semanticReview);
}
