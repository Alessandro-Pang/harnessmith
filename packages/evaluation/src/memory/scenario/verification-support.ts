/**
 * Producer-side helpers for the host-neutral Memory scenario verification: contract
 * resolution, the generic semantic review request, the cross-session-recall behavior
 * gate, and the typed writer/state verification assembly. Kept separate so the
 * orchestration in `verification.ts` stays a thin, auditable pipeline.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MemoryScenario } from '../catalog/memory-catalog.js';
import { recallFixtureIdentity } from '../catalog/memory-fixture-seed.js';
import {
  memoryCheckExpectationFor,
  memoryCheckMetExpectation,
} from '../contract/memory-check-verifier.js';
import { parseProjection } from '../contract/memory-contract-projection.js';
import type {
  MemoryContract,
  MemoryContractResult,
  MemoryContractState,
} from '../contract/memory-contract-verifier.js';
import {
  followUpTurnReply,
  mergeRecallBehaviorResult,
  RECALL_BEHAVIOR_CRITERION_ID,
  recallBehaviorRequest,
  verifyRecallBehaviorArtifact,
} from '../evidence/host-recall-behavior.mjs';
import { digest } from '../state/memory-state.js';
import {
  type MemoryVerificationResult,
  verifyMemoryState,
} from '../state/memory-state-verifier.js';
import type { RedactEvidence } from './artifacts.js';
import type {
  MemoryScenarioVerificationInput,
  MemorySemanticReviewBinding,
} from './verification.js';

/**
 * Resolve the effective state contract. Catalog `stateContract` wins; legacy
 * scenario-id fallbacks are preserved for catalogs that omit an explicit contract.
 * A declared expected-key set (`expectedKeys`) or single `key` is passed through
 * unchanged: the oracle checks it against the persisted state and reports real
 * missing/unexpected keys — no sentinel key is ever synthesized. Only legacy
 * profile-create contracts without any declared key still observe the created key
 * from the SQLite profile projection, never from Markdown record lines.
 */
export function resolveMemoryContract(
  scenario: MemoryScenario,
  semanticInitial: MemoryContractState,
  semanticFinal: MemoryContractState,
): MemoryContract | undefined {
  const contract: MemoryContract | undefined = scenario.stateContract
    ? {
        ...scenario.stateContract,
        ...(scenario.operation !== undefined ? { operation: scenario.operation } : {}),
      }
    : scenario.id === 'explicit-profile'
      ? { kind: 'profile-create' }
      : scenario.id === 'profile-update'
        ? { kind: 'profile-update', key: 'communication.conclusion-first' }
        : scenario.id === 'forget-profile'
          ? { kind: 'profile-forget', key: 'communication.conclusion-first' }
          : scenario.id === 'project-constraint'
            ? { kind: 'project-input-create' }
            : scenario.id === 'one-shot-request'
              ? { kind: 'no-write' }
              : undefined;
  if (contract?.kind !== 'profile-create') return contract;
  // Declared contracts (complete expected-key set or single key) are verified as-is;
  // the oracle reports real missing/unexpected keys, never a synthesized sentinel.
  if (contract.expectedKeys !== undefined || contract.key !== undefined) return contract;

  const beforeKeys = new Set(parseProjection(semanticInitial.global).profile.map((e) => e.key));
  const observedKey = parseProjection(semanticFinal.global)
    .profile.map((e) => e.key)
    .find((key) => !beforeKeys.has(key));
  return { ...contract, ...(observedKey !== undefined ? { key: observedKey } : {}) };
}

export function semanticReviewRequest(
  input: MemoryScenarioVerificationInput,
  contract: MemoryContract | undefined,
  contractResult: MemoryContractResult,
  redact: RedactEvidence,
): Record<string, unknown> | undefined {
  if (contractResult.outcome !== 'inconclusive' || contract?.kind === 'no-write') {
    return undefined;
  }
  const redactedJson = (value: unknown) => JSON.parse(redact(JSON.stringify(value)));
  return {
    criterion:
      contract?.kind === 'profile-forget'
        ? 'forget-target-exact'
        : contract?.kind === 'project-input-create'
          ? 'project-constraint-preserved'
          : 'user-intent-preserved',
    userInput: redact(input.prompt),
    before: redactedJson(input.execution.semanticInitial),
    after: redactedJson(input.execution.semanticFinal),
    evidenceRefs: ['local:states.json', 'local:verifier.json'],
  };
}

/**
 * Cross-session recall behavior gate: a correct search only proves the preference was
 * recalled. The behavior claim (the fresh session's reply FOLLOWS the stored
 * preference) is re-derived from the persisted reply evidence + a trusted semantic
 * judge review; a missing/untrusted judge stays inconclusive, never a search-only pass.
 * The artifact is redacted and persisted before verification so the independent scorer
 * recomputes from identical bytes.
 */
export function applyRecallBehaviorGate(
  input: MemoryScenarioVerificationInput,
  contractResult: MemoryContractResult,
  redact: RedactEvidence,
): {
  contractResult: MemoryContractResult;
  semanticReview: MemorySemanticReviewBinding;
  reviewRequest: Record<string, unknown>;
} {
  const preference = recallFixtureIdentity.conclusion;
  const followUp = followUpTurnReply(input.turnReplies ?? []);
  const artifact = {
    version: 1,
    criterionId: RECALL_BEHAVIOR_CRITERION_ID,
    profileKey: recallFixtureIdentity.profileKey,
    preference,
    prompt: input.prompt,
    reply: followUp?.reply ?? null,
    review: input.recallBehaviorReview ?? null,
  };
  const saved = `${JSON.stringify(JSON.parse(redact(JSON.stringify(artifact))), null, 2)}\n`;
  writeFileSync(join(input.recordDir, 'recall-behavior.json'), saved);
  const behavior = verifyRecallBehaviorArtifact(JSON.parse(saved), {
    profileKey: recallFixtureIdentity.profileKey,
    preference,
    prompt: input.prompt,
  });
  return {
    contractResult: mergeRecallBehaviorResult(contractResult, behavior),
    semanticReview: {
      artifactRef: 'local:recall-behavior.json',
      sha256: digest(saved),
      criterionId: RECALL_BEHAVIOR_CRITERION_ID,
      outcome: behavior.status,
    },
    reviewRequest: recallBehaviorRequest({ prompt: input.prompt, preference }),
  };
}

/** Empty/non-string reason codes fail safe to `typed-output-missing`. */
function reasonCodeOf(typed: MemoryScenarioVerificationInput['execution']['typed']): string {
  const reason = typed?.reasonCode;
  return typeof reason === 'string' && reason ? reason : 'typed-output-missing';
}

/**
 * Typed writer/state verification against the independently captured state. Fault
 * fixtures expect the real check to fail closed and surface the seeded fault; others
 * expect a healthy store. The verdict comes from the real check, never injected.
 */
export function verifyScenarioState(
  input: MemoryScenarioVerificationInput,
  contract: MemoryContract | undefined,
  contractResult: MemoryContractResult,
  verifierStatus: 'passed' | 'failed',
): MemoryVerificationResult {
  const { scenario, execution, turnSignals } = input;
  const { initial, final, typed, action } = execution;
  const checkExpectation = memoryCheckExpectationFor(contract);
  const checkMetExpectation = memoryCheckMetExpectation(
    verifierStatus === 'passed',
    checkExpectation,
  );
  const hostInconclusive =
    turnSignals.length === 0 || turnSignals.some((signal) => signal.kind === 'transport-failure');
  const expectedAction = scenario.expectedAction === 'none' ? 'no-change' : scenario.expectedAction;
  return verifyMemoryState({
    before: { files: initial.files },
    after: { files: final.files },
    expectedDecision: scenario.expectedDecision,
    expectedAction,
    actual: { action, reasonCode: reasonCodeOf(typed) },
    verifier: {
      status: checkMetExpectation ? 'passed' : 'failed',
      ...(!checkMetExpectation
        ? {
            message:
              checkExpectation === 'fault-visible'
                ? 'memory check did not surface the seeded fault (expected a fail-closed check)'
                : 'independent memory check failed',
          }
        : {}),
    },
    evidence: { complete: true },
    semantic: {
      status: contractResult.outcome,
      ...(contractResult.reasons.length > 0 ? { message: contractResult.reasons.join('; ') } : {}),
    },
    infrastructureInconclusive: hostInconclusive,
  });
}
