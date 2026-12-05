/**
 * Independent re-derivation of the Memory typed-writer/state verification from the
 * persisted artifacts, mirroring the producer (`memory-scenario-execution` +
 * `verification-support`). The typed action/decision is recomputed from the
 * authoritative command evidence and the independent file-state transition — never
 * trusted from `record.actualDecision` — so a forged action can never stand in for the
 * producer's real typed observation. Kept separate so the scorer orchestration stays a
 * thin, auditable pipeline.
 */
import { isMemoryAction, type MemoryAction } from '../../memory/catalog/memory-catalog.js';
import {
  memoryCheckExpectationFor,
  memoryCheckMetExpectation,
} from '../../memory/contract/memory-check-verifier.js';
import type { MemoryContractResult } from '../../memory/contract/memory-contract-verifier.js';
import {
  extractTypedWriterOutput,
  type HostCommandEvidence,
  memoryOperationRequiresCommand,
  reconcileHandoffCreatedUpdate,
  reconcileTypedWriterWithState,
} from '../../memory/evidence/host-evidence.mjs';
import { verifyMemoryState } from '../../memory/state/memory-state-verifier.js';

type JsonRecord = Record<string, unknown>;

function object(value: unknown, label: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as JsonRecord;
}

/** Strict path-to-digest file-state parsing shared with the scorer's digest checks. */
export function fileState(value: unknown, label: string) {
  const state = object(value, label);
  const files = object(state.files, `${label}.files`);
  for (const [path, digest] of Object.entries(files)) {
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/u.test(digest)) {
      throw new Error(`${label}.files contains an invalid digest for ${path}`);
    }
  }
  return { files: files as Record<string, string> };
}

/** Empty/non-string reason codes fail safe to `typed-output-missing` (producer mirror). */
function reasonCodeOf(typed: { action?: unknown; reasonCode?: unknown } | undefined): string {
  const reason = typed?.reasonCode;
  return typeof reason === 'string' && reason ? reason : 'typed-output-missing';
}

/** Recompute the typed-writer/state verification from the persisted artifacts,
 *  identical to the producer; the check expectation comes from the catalog contract
 *  and the real saved check (a fault fixture must surface a fail-closed check).
 *
 *  The typed action/decision is RE-DERIVED from the authoritative command evidence
 *  (ledger when installed, else text) through the same shared extraction and
 *  operation-scoped reconciliation the producer uses, against the independent
 *  file-state transition — never trusted from `record.actualDecision`. The caller
 *  exact-compares the re-derived action/decision with the record. */
export function rederiveStateVerification(
  record: JsonRecord,
  scenario: JsonRecord,
  states: JsonRecord,
  semanticResult: MemoryContractResult,
  oracleCommands: HostCommandEvidence[],
  changedPaths: string[],
  fixture?: { repo: string; repoRealpath?: string; scope?: 'global' | 'project' },
) {
  const verifier = object(record.verifier, 'Memory verifier');
  const expectedAction = scenario.expectedAction === 'none' ? 'no-change' : scenario.expectedAction;
  const checkExpectation = memoryCheckExpectationFor(
    scenario.stateContract as { kind?: string; trigger?: string } | undefined,
  );
  const checkMet = memoryCheckMetExpectation(verifier.passed === true, checkExpectation);
  const before = fileState(states.initial, 'states.initial');
  // Independent file-state transition, identical to the producer's captureFinalState.
  const inferredAction = changedPaths.length
    ? Object.keys(before.files).length === 0
      ? 'created'
      : 'updated'
    : 'no-change';
  // Producer mirror: extract the typed writer scoped to the scenario operation's OWN
  // candidate commands first (a later close/supersede never overwrites the target
  // capture), then reconcile a later idempotent re-run with the independent transition
  // using the SAME fixture/operation selection.
  const operationScenario = scenario as {
    expectedDecision: string;
    expectedAction?: string;
    operation?: string;
  };
  let typed: { action?: unknown; reasonCode?: unknown } | undefined = extractTypedWriterOutput(
    oracleCommands,
    operationScenario.operation,
    fixture,
  );
  typed = reconcileTypedWriterWithState(
    operationScenario,
    oracleCommands,
    typed,
    inferredAction,
    fixture,
  );
  typed = reconcileHandoffCreatedUpdate(operationScenario, oracleCommands, typed, fixture);
  const typedAction = typed && isMemoryAction(typed.action) ? typed.action : null;
  const action: MemoryAction = memoryOperationRequiresCommand(operationScenario)
    ? (typedAction ?? 'no-change')
    : (typedAction ?? inferredAction);
  const verification = verifyMemoryState({
    before,
    after: fileState(states.final, 'states.final'),
    expectedDecision: scenario.expectedDecision as 'write' | 'no-write' | 'proposed' | 'blocked',
    ...(typeof expectedAction === 'string'
      ? { expectedAction: expectedAction as MemoryAction }
      : {}),
    actual: { action, reasonCode: reasonCodeOf(typed) },
    verifier: { status: checkMet ? 'passed' : 'failed' },
    evidence: { complete: true },
    semantic: { status: semanticResult.outcome },
  });
  return { verification, action };
}
