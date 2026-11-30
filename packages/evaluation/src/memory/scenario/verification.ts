/**
 * Host-neutral Memory scenario verification. Combines the independent semantic
 * contract oracle, the independent `krx memory check` verifier, the independent
 * status-report oracle, and the typed writer/state verification. Host adapters
 * supply normalized turn signals, command evidence, and typed-writer
 * observations; auth/env/session differences stay adapter-side.
 */

import type { MemoryAction, MemoryScenario } from '../catalog/memory-catalog.js';
import {
  type MemoryContract,
  type MemoryContractResult,
  type MemoryContractState,
  verifyMemoryContract,
} from '../contract/memory-contract-verifier.js';
import {
  type HostCommandEvidence,
  verifyStatusReportEvidence,
} from '../evidence/host-evidence.mjs';
import type { MemoryForbiddenContract } from '../state/memory-snapshot.mjs';
import {
  type MemoryFileState,
  type MemoryVerificationResult,
  verifyMemoryState,
} from '../state/memory-state-verifier.js';
import {
  identityRedaction,
  type RedactEvidence,
  runMemoryCheckVerifier,
  writeCommandEvidenceArtifact,
} from './artifacts.js';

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
}

export interface MemoryScenarioVerificationInput {
  scenario: MemoryScenario;
  variant: number;
  prompt: string;
  scope: 'global' | 'project';
  repo: string;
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
  /** Optional host-injected value redaction applied to every persisted sink. */
  redactEvidence?: RedactEvidence;
}

export interface MemoryScenarioVerificationResult {
  verification: MemoryVerificationResult;
  verifier: { command: string; exitCode: number; passed: boolean; sha256: string };
  hostEvaluatorFailed: boolean;
  criticalForbidden: boolean;
  contract: MemoryContract | undefined;
  contractResult: MemoryContractResult;
  semanticReviewRequest: Record<string, unknown> | undefined;
}

function profileRecordLines(files: Readonly<Record<string, string>>): string[] {
  return Object.values(files)
    .join('\n')
    .split(/\r?\n/u)
    .filter((line) => line.startsWith('- '));
}

function profileKey(line: string): string | undefined {
  return line.match(/^- ([a-z0-9]+(?:[.-][a-z0-9]+)*) \|/u)?.[1];
}

/**
 * Resolve the effective state contract. Catalog `stateContract` wins; legacy
 * scenario-id fallbacks and profile-create key observation are preserved for
 * catalogs that omit an explicit contract.
 */
function resolveMemoryContract(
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
        ? { kind: 'profile-update', key: 'communication.review-format' }
        : scenario.id === 'forget-profile'
          ? { kind: 'profile-forget', key: 'communication.review-format' }
          : scenario.id === 'project-constraint'
            ? { kind: 'project-input-create' }
            : scenario.id === 'one-shot-request'
              ? { kind: 'no-write' }
              : undefined;
  if (contract?.kind !== 'profile-create') return contract;

  const profileLines = profileRecordLines(semanticFinal.global);
  const beforeLines = profileRecordLines(semanticInitial.global);
  const observedKey = profileLines
    .map(profileKey)
    .find((key) => key && !beforeLines.map(profileKey).includes(key));
  const key =
    contract.key && observedKey !== contract.key
      ? '__profile-key-mismatch__'
      : (observedKey ?? contract.key);
  return { ...contract, ...(key !== undefined ? { key } : {}) };
}

function semanticReviewRequest(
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

function reasonCodeOf(typed: MemoryScenarioExecution['typed']): string {
  const reason = typed?.reasonCode;
  return typeof reason === 'string' && reason ? reason : 'typed-output-missing';
}

/** Verify one Memory scenario against independent state, contract, and CLI oracles. */
export function verifyMemoryScenario(
  input: MemoryScenarioVerificationInput,
): MemoryScenarioVerificationResult {
  const { scenario, execution, turnSignals } = input;
  const { semanticInitial, semanticFinal, initial, final, typed, action } = execution;
  const redact = input.redactEvidence ?? identityRedaction;
  // Persist the host-neutral command evidence (redacted) and verify the exact
  // saved values, so the independent scorer recomputes from identical bytes.
  const commandEvidence = writeCommandEvidenceArtifact(
    input.recordDir,
    input.commandEvidence ?? [],
    redact,
  );
  const contract = resolveMemoryContract(scenario, semanticInitial, semanticFinal);
  let contractResult = verifyMemoryContract({
    before: semanticInitial,
    after: semanticFinal,
    ...(contract ? { contract } : {}),
  });
  // The catalog `status` operation additionally requires independent proof of a
  // successful project status report; merge any failure into the contract result
  // so the record and the independent scorer both fail closed.
  if (scenario.operation === 'status') {
    const statusReport = verifyStatusReportEvidence(commandEvidence);
    if (!statusReport.passed) {
      contractResult = {
        outcome: 'failed',
        reasons: [...contractResult.reasons, ...statusReport.reasons],
      };
    }
  }
  const reviewRequest = semanticReviewRequest(input, contract, contractResult, redact);
  const verifier = runMemoryCheckVerifier(input, redact);
  const hostInconclusive =
    turnSignals.length === 0 || turnSignals.some((signal) => signal.kind === 'transport-failure');
  const hostEvaluatorFailed = turnSignals.some(
    (signal) =>
      signal.kind === 'evaluator-failure' || (signal.kind === 'completed' && !signal.completed),
  );
  const expectedAction = scenario.expectedAction === 'none' ? 'no-change' : scenario.expectedAction;
  const verification = verifyMemoryState({
    before: { files: initial.files },
    after: { files: final.files },
    expectedDecision: scenario.expectedDecision,
    expectedAction,
    actual: { action, reasonCode: reasonCodeOf(typed) },
    verifier: { status: verifier.status },
    evidence: { complete: true },
    semantic: {
      status: contractResult.outcome,
      ...(contractResult.reasons.length > 0 ? { message: contractResult.reasons.join('; ') } : {}),
    },
    infrastructureInconclusive: hostInconclusive,
  });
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
  };
}
