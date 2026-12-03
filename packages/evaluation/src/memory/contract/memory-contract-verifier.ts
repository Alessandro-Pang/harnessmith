/** Independent semantic state oracle for Memory evaluations (schema 2).
 * It consumes persisted SQLite row projections + body digests captured by the
 * read-only reader, never a model transcript, regex over replies, or legacy
 * Markdown/profile.md frontmatter. Free-form conclusions still require a separate
 * semantic review artifact. Contract types live in memory-contract-shared;
 * operation-level structural checks live in memory-contract-operations;
 * kind-specific state checks live in memory-contract-kind-checks.
 */
import {
  deterministicOrSemantic,
  type MemoryContractCheckInput,
  profileControlCheck,
  projectInputCreateCheck,
  typedOperationContractCheck,
  unchangedDurableStateCheck,
} from './memory-contract-kind-checks.js';
import { typedReportCheck } from './memory-contract-operations.js';
import { durableFiles, parseProjection, profileByKey } from './memory-contract-projection.js';
import {
  changed,
  isRegisteredProfileDimension,
  type MemoryContract,
  type MemoryContractKind,
  type MemoryContractResult,
  type MemoryContractState,
  result,
  type SemanticReview,
} from './memory-contract-shared.js';

export type {
  MemoryContract,
  MemoryContractResult,
  MemoryContractState,
} from './memory-contract-shared.js';

const profileContractKinds = new Set<MemoryContractKind>([
  'profile-create',
  'profile-update',
  'profile-forget',
]);

/** Multi-dimension profile-create: the declared expected-key set must match the newly
 *  created keys exactly. Missing/unexpected reasons name the REAL observed keys; no
 *  sentinel key is ever synthesized. Each expected key must be a registered dimension
 *  and a fresh explicit/high versioned entry. */
function profileCreateExpectedKeysCheck(
  contract: MemoryContract,
  beforeGlobal: ReturnType<typeof parseProjection>,
  afterGlobal: ReturnType<typeof parseProjection>,
  semanticReview: SemanticReview | undefined,
): MemoryContractResult {
  const expectedKeys = contract.expectedKeys ?? [];
  if (expectedKeys.length === 0)
    return result('inconclusive', 'profile contract has no stable key');
  for (const key of expectedKeys) {
    if (!isRegisteredProfileDimension(key))
      return result('failed', `profile key is not a registered stable dimension: ${key}`);
  }
  const beforeKeys = new Set(beforeGlobal.profile.map((row) => row.key));
  const addedKeys = afterGlobal.profile.map((row) => row.key).filter((key) => !beforeKeys.has(key));
  const added = new Set(addedKeys);
  const missing = expectedKeys.filter((key) => !added.has(key));
  const unexpected = addedKeys.filter((key) => !expectedKeys.includes(key));
  if (missing.length > 0 || unexpected.length > 0) {
    return result(
      'failed',
      ...(missing.length > 0
        ? [`profile create missing expected keys: ${missing.join(', ')}`]
        : []),
      ...(unexpected.length > 0
        ? [`profile create wrote unexpected keys: ${unexpected.join(', ')}`]
        : []),
    );
  }
  if (afterGlobal.profile.length !== beforeGlobal.profile.length + expectedKeys.length)
    return result('failed', 'profile create did not add exactly the expected stable keys');
  for (const key of expectedKeys) {
    const next = profileByKey(afterGlobal, key);
    const explicitHigh =
      next !== undefined &&
      next.evidence === 'explicit' &&
      next.confidence === 'high' &&
      next.value.length > 0;
    if (!explicitHigh)
      return result(
        'failed',
        `profile create did not persist an explicit/high conclusion for ${key}`,
      );
    if (next.revision !== 1 || next.content_digest.length === 0)
      return result('failed', `profile create did not persist a fresh versioned entry for ${key}`);
  }
  return deterministicOrSemantic(contract, semanticReview);
}

function profileContractCheck(input: MemoryContractCheckInput): MemoryContractResult {
  const { contract, before, after } = input;
  if (changed(durableFiles(before.project, 'p'), durableFiles(after.project, 'p')))
    return result('failed', 'profile operation changed project scope');
  const beforeGlobal = parseProjection(before.global);
  const afterGlobal = parseProjection(after.global);
  if (!beforeGlobal.present || !afterGlobal.present)
    return result('inconclusive', 'schema-2 global profile projection is missing');
  if (contract.kind === 'profile-create' && contract.expectedKeys !== undefined)
    return profileCreateExpectedKeysCheck(
      contract,
      beforeGlobal,
      afterGlobal,
      input.semanticReview,
    );
  if (!contract.key) return result('inconclusive', 'profile contract has no stable key');
  if (!isRegisteredProfileDimension(contract.key))
    return result('failed', `profile key is not a registered stable dimension: ${contract.key}`);
  const prior = profileByKey(beforeGlobal, contract.key);
  const next = profileByKey(afterGlobal, contract.key);
  if (contract.kind === 'profile-create') {
    if (prior || !next || afterGlobal.profile.length !== beforeGlobal.profile.length + 1)
      return result('failed', 'profile create did not add exactly one stable key');
    if (next.evidence !== 'explicit' || next.confidence !== 'high' || next.value.length === 0)
      return result('failed', 'profile create did not persist an explicit/high conclusion');
    if (next.revision !== 1 || next.content_digest.length === 0)
      return result('failed', 'profile create did not persist a fresh versioned entry');
    return deterministicOrSemantic(contract, input.semanticReview);
  }
  if (contract.kind === 'profile-update') {
    const sameIdentity =
      prior !== undefined &&
      next !== undefined &&
      afterGlobal.profile.length === beforeGlobal.profile.length;
    const valueChanged =
      prior !== undefined &&
      next !== undefined &&
      (prior.value !== next.value ||
        prior.evidence !== next.evidence ||
        prior.confidence !== next.confidence ||
        prior.source_ref !== next.source_ref ||
        prior.content_digest !== next.content_digest);
    const inPlace =
      prior !== undefined &&
      next !== undefined &&
      next.revision === prior.revision + 1 &&
      next.parent_content_digest === prior.content_digest;
    if (!sameIdentity || !valueChanged || !inPlace)
      return result(
        'failed',
        'profile update did not change exactly the requested stable key in place',
      );
    return deterministicOrSemantic(contract, input.semanticReview);
  }
  return !prior || next || afterGlobal.profile.length !== beforeGlobal.profile.length - 1
    ? result('failed', 'profile forget did not remove exactly the requested key')
    : result('passed');
}

export function verifyMemoryContract(input: {
  before: MemoryContractState;
  after: MemoryContractState;
  contract?: MemoryContract;
  semanticReview?: SemanticReview | undefined;
}): MemoryContractResult {
  const contract = input.contract;
  if (!contract) return result('inconclusive', 'scenario has no typed state contract');
  const checkInput: MemoryContractCheckInput = {
    contract,
    before: input.before,
    after: input.after,
    semanticReview: input.semanticReview,
  };
  if (contract.kind === 'typed-report')
    return typedReportCheck(contract, input.before, input.after);
  if (contract.kind === 'no-write')
    return unchangedDurableStateCheck(
      checkInput,
      'no-write contract changed global or project durable state',
    );
  if (contract.kind === 'project-input-idempotent')
    return unchangedDurableStateCheck(checkInput, 'duplicate project input changed durable state');
  if (contract.kind === 'profile-control') return profileControlCheck(checkInput);
  if (contract.kind === 'typed-operation') return typedOperationContractCheck(checkInput);
  if (profileContractKinds.has(contract.kind)) return profileContractCheck(checkInput);
  if (contract.kind === 'project-input-create') return projectInputCreateCheck(checkInput);
  return result('inconclusive', `unsupported contract ${contract.kind}`);
}
