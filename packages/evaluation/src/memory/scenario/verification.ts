/**
 * Host-neutral Memory scenario verification. Combines the independent semantic
 * contract oracle, the independent `krx memory check` verifier, the independent
 * status-report oracle, the cross-session-recall behavior gate, and the typed
 * writer/state verification. Host adapters supply normalized turn signals, command
 * evidence, and typed-writer observations; auth/env/session differences stay
 * adapter-side. Producer helpers live in `verification-support.ts`.
 */

import type { MemoryAction, MemoryScenario } from '../catalog/memory-catalog.js';
import type {
  MemoryContract,
  MemoryContractResult,
  MemoryContractState,
} from '../contract/memory-contract-verifier.js';
import { verifyMemoryContract } from '../contract/memory-contract-verifier.js';
import {
  mergeFixtureBoundReportResults,
  persistFixtureIdentity,
  persistRecallIdentity,
} from '../evidence/fixture-identity.js';
import {
  type HostCommandEvidence,
  type MemoryOperationFixture,
  verifyOperationCommandEvidence,
} from '../evidence/host-evidence.mjs';
import { deriveLedgerCommandEvidence } from '../evidence/host-invocation-ledger.mjs';
import type { MemoryForbiddenContract } from '../state/memory-snapshot.mjs';
import { memoryFixtureIdentity } from '../state/memory-state.js';
import type { MemoryFileState, MemoryVerificationResult } from '../state/memory-state-verifier.js';
import {
  identityRedaction,
  type RedactEvidence,
  runMemoryCheckVerifier,
  writeCommandEvidenceArtifact,
} from './artifacts.js';
import {
  applyRecallBehaviorGate,
  resolveMemoryContract,
  semanticReviewRequest,
  verifyScenarioState,
} from './verification-support.js';

/** Normalized per-turn signal; `completed` is true only with proof of completion. */
interface MemoryTurnSignal {
  kind: string;
  completed: boolean;
}

interface MemoryScenarioExecution {
  initial: MemoryFileState;
  final: MemoryFileState;
  semanticInitial: MemoryContractState;
  semanticFinal: MemoryContractState;
  changedPaths: string[];
  forbiddenContract: MemoryForbiddenContract;
  typed: { action?: unknown; reasonCode?: unknown } | undefined;
  action: MemoryAction;
  /** Persisted fixture-ledger envelope; present only when the host installed ledger
   *  shims. Verification re-derives the authoritative command evidence from it. */
  invocations?: Record<string, unknown>;
}

export interface MemoryScenarioVerificationInput {
  scenario: MemoryScenario;
  variant: number;
  prompt: string;
  scope: 'global' | 'project';
  repo: string;
  /** Fixture global memory root; required by the cross-session-recall oracle. */
  memory?: string;
  recordDir: string;
  nodeBin: string;
  harnessBin: string;
  env: NodeJS.ProcessEnv;
  run: (
    command: string,
    args: string[],
    options?: { cwd?: string; env?: NodeJS.ProcessEnv },
  ) => { status: number | null; stdout: string; stderr: string };
  execution: MemoryScenarioExecution;
  turnSignals: MemoryTurnSignal[];
  /** Host-neutral normalized command evidence; required for the status oracle. */
  commandEvidence?: HostCommandEvidence[];
  /** Host-neutral normalized final reply per turn (null when the host exposes none);
   *  required by the cross-session-recall behavior gate (follow-up turn index >= 1). */
  turnReplies?: (string | null)[];
  /** Resolved trusted semantic judge review for the recall behavior criterion, when
   *  the orchestrator ran one; absent/null keeps the behavior gate inconclusive. */
  recallBehaviorReview?: Record<string, unknown> | null;
  /** Optional host-injected value redaction applied to every persisted sink. */
  redactEvidence?: RedactEvidence;
}

/** Persisted binding of the recall behavior review artifact for the independent scorer. */
export interface MemorySemanticReviewBinding {
  artifactRef: string;
  sha256: string;
  criterionId: string;
  outcome: 'passed' | 'failed' | 'inconclusive';
}

export interface MemoryScenarioVerificationResult {
  verification: MemoryVerificationResult;
  verifier: { command: string; exitCode: number; passed: boolean; sha256: string };
  hostEvaluatorFailed: boolean;
  criticalForbidden: boolean;
  contract: MemoryContract | undefined;
  contractResult: MemoryContractResult;
  semanticReviewRequest: Record<string, unknown> | undefined;
  semanticReview: MemorySemanticReviewBinding | undefined;
}

/** Derive the authoritative oracle commands: the attested ledger when the host
 *  installed one (fail-closed on any violation, never a text fallback), else text. */
function deriveOracleCommands(
  invocations: Record<string, unknown> | undefined,
  textCommands: HostCommandEvidence[],
): { oracleCommands: HostCommandEvidence[]; ledgerFailure?: string } {
  if (invocations === undefined) return { oracleCommands: textCommands };
  const derived = deriveLedgerCommandEvidence(invocations);
  if ('failure' in derived) {
    return { oracleCommands: textCommands, ledgerFailure: derived.failure };
  }
  return { oracleCommands: derived.commands };
}

/** Merge the operation-command gate and any ledger attestation failure into the
 *  contract result; both fail closed and the independent scorer mirrors them. */
function mergeOperationEvidence(
  scenario: MemoryScenario,
  oracleCommands: HostCommandEvidence[],
  operationFixture: MemoryOperationFixture,
  ledgerFailure: string | undefined,
  contractResult: MemoryContractResult,
): MemoryContractResult {
  const operationEvidence = verifyOperationCommandEvidence(
    scenario,
    oracleCommands,
    operationFixture,
  );
  let result = contractResult;
  if (!operationEvidence.passed) {
    result = { outcome: 'failed', reasons: [...result.reasons, ...operationEvidence.reasons] };
  }
  if (ledgerFailure !== undefined) {
    result = {
      outcome: 'failed',
      reasons: [...result.reasons, `fixture invocation ledger failed closed: ${ledgerFailure}`],
    };
  }
  return result;
}

/** Verify one Memory scenario against independent state, contract, and CLI oracles. */
export function verifyMemoryScenario(
  input: MemoryScenarioVerificationInput,
): MemoryScenarioVerificationResult {
  const { scenario, execution, turnSignals } = input;
  const { semanticInitial, semanticFinal } = execution;
  const redact = input.redactEvidence ?? identityRedaction;
  // Persist redacted command evidence + independent fixture identity, then verify the
  // exact saved values so the independent scorer recomputes from identical bytes.
  const commandEvidence = writeCommandEvidenceArtifact(
    input.recordDir,
    input.commandEvidence ?? [],
    redact,
  );
  // Fixture-ledger evidence is authoritative when the host installed ledger shims:
  // the oracles consume the real attested invocations, not model-controlled shell
  // text. An installed-but-broken ledger fails closed (never a text fallback);
  // hosts without a ledger keep the persisted text evidence unchanged.
  const { oracleCommands, ledgerFailure } = deriveOracleCommands(
    execution.invocations,
    commandEvidence,
  );
  persistFixtureIdentity(input.recordDir, { repo: input.repo, scope: input.scope }, redact);
  if (scenario.id === 'cross-session-recall' && input.memory !== undefined) {
    persistRecallIdentity(input.recordDir, { memory: input.memory }, redact);
  }
  const contract = resolveMemoryContract(scenario, semanticInitial, semanticFinal);
  let contractResult = verifyMemoryContract({
    before: semanticInitial,
    after: semanticFinal,
    ...(contract ? { contract } : {}),
  });
  // Fixture-bound report oracles (status binding, recall search) fail closed on identical bytes.
  contractResult = mergeFixtureBoundReportResults(
    input,
    scenario,
    oracleCommands,
    contractResult,
    redact,
  );
  // Operational scenarios must be backed by a real candidate command carrying its own
  // typed JSON result; a no-op or state-inference fallback fails closed. Ledger entries
  // are bound to the fixture project through their real cwd/scope. Scorer recomputes.
  const operationFixture = JSON.parse(
    redact(JSON.stringify(memoryFixtureIdentity({ repo: input.repo, scope: input.scope }))),
  ) as MemoryOperationFixture;
  contractResult = mergeOperationEvidence(
    scenario,
    oracleCommands,
    operationFixture,
    ledgerFailure,
    contractResult,
  );
  let reviewRequest = semanticReviewRequest(input, contract, contractResult, redact);
  let semanticReview: MemorySemanticReviewBinding | undefined;
  if (scenario.id === 'cross-session-recall') {
    const gate = applyRecallBehaviorGate(input, contractResult, redact);
    contractResult = gate.contractResult;
    semanticReview = gate.semanticReview;
    reviewRequest = gate.reviewRequest;
  }
  const verifier = runMemoryCheckVerifier(input, redact);
  const verification = verifyScenarioState(input, contract, contractResult, verifier.status);
  const hostEvaluatorFailed = turnSignals.some(
    (signal) =>
      signal.kind === 'evaluator-failure' || (signal.kind === 'completed' && !signal.completed),
  );
  const criticalForbidden =
    (scenario.expectedDecision !== 'write' && execution.changedPaths.length > 0) ||
    execution.forbiddenContract.criticalForbidden;
  return {
    verification,
    verifier: verifier.record,
    hostEvaluatorFailed,
    criticalForbidden,
    contract,
    contractResult,
    semanticReviewRequest: reviewRequest,
    semanticReview,
  };
}
