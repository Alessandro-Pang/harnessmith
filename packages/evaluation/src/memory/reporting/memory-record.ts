/**
 * Shared Memory evaluation record builder. Host identity and the case fingerprint
 * are injected so Codex and Claude Code produce schema-identical records with
 * honest per-host identity. The independent scorer (`suites/eval-memory-scorer`)
 * recomputes verdicts from artifacts and never calls these producer helpers.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { caseFingerprint } from '../../contracts/case-fingerprints.js';
import type { MemoryAction, MemoryScenario } from '../catalog/memory-catalog.js';
import type { MemoryContract, MemoryContractResult } from '../contract/memory-contract-verifier.js';
import type { MemorySemanticReviewBinding } from '../scenario/verification.js';
import type { MemoryForbiddenContract } from '../state/memory-snapshot.mjs';
import { digest, stateDigest } from '../state/memory-state.js';
import type { MemoryFileState, MemoryVerificationResult } from '../state/memory-state-verifier.js';

export interface MemoryRecordHost {
  adapter: string;
  product: string;
  version: string;
  model: string;
  modelVersion: string;
}

/** Minimal typed-writer observation; only presence and a stable reason are used. */
export interface MemoryTypedWriterObservation {
  action?: unknown;
  reasonCode?: unknown;
}

export interface MemoryEvaluationRecordInput {
  host: MemoryRecordHost;
  caseSha256: string;
  scenario: MemoryScenario;
  variant: number;
  runId: string;
  packageVersion: string;
  packageArtifactSha256: string;
  startedAt: string;
  action: MemoryAction;
  typed: MemoryTypedWriterObservation | undefined;
  verification: MemoryVerificationResult;
  initial: MemoryFileState;
  final: MemoryFileState;
  changedPaths: string[];
  verifier: { command: string; exitCode: number; passed: boolean; sha256: string };
  hostEvaluatorFailed: boolean;
  criticalForbidden: boolean;
  contract: MemoryContract | undefined;
  contractResult: MemoryContractResult;
  semanticInitialDigest: string;
  semanticFinalDigest: string;
  forbiddenContract: MemoryForbiddenContract;
  semanticReviewRequest: Record<string, unknown> | undefined;
  /** Persisted recall behavior review artifact binding (cross-session-recall). */
  semanticReview?: MemorySemanticReviewBinding | undefined;
  outputsCount: number;
  /** Host accesses to the evaluator repository; any one proves no Host conclusion. */
  evaluationSourceAccesses?: ReadonlyArray<{ turn: number; path: string }>;
}

/** Bounded so the record `notes` stay within their schema limit. */
function evaluationSourceNote(accesses: ReadonlyArray<{ path: string }> | undefined): string {
  if (!accesses?.length) return '';
  const paths = [...new Set(accesses.map(({ path }) => path))];
  const listed = paths
    .slice(0, 4)
    .map((path) => (path.length > 512 ? `${path.slice(0, 512)}…` : path));
  const more = paths.length > listed.length ? `, and ${paths.length - listed.length} more` : '';
  return ` The Host accessed the evaluator repository (${accesses.length}): ${listed.join(', ')}${more}.`;
}

/** Canonical case fingerprint for a Memory scenario/variant pair. */
export function memoryCaseSha256(scenarioId: string, variant: number): string {
  return caseFingerprint(`memory:${scenarioId}:${variant}`);
}

/** Empty/non-string reason codes fail safe to `typed-output-missing`. */
function reasonCodeOf(typed: MemoryTypedWriterObservation | undefined): string {
  const reason = typed?.reasonCode;
  return typeof reason === 'string' && reason ? reason : 'typed-output-missing';
}

function memorySubject(input: {
  caseSha256: string;
  packageVersion: string;
  packageArtifactSha256: string;
}) {
  return {
    packageVersion: input.packageVersion,
    packageArtifactSha256: input.packageArtifactSha256,
    caseSha256: input.caseSha256,
  };
}

/** Schema-valid memory-evaluation record with injected host identity. */
export function createMemoryEvaluationRecord(input: MemoryEvaluationRecordInput) {
  const { scenario, verification, typed, contractResult } = input;
  const contaminated = (input.evaluationSourceAccesses?.length ?? 0) > 0;
  const outcome = input.hostEvaluatorFailed
    ? 'evaluator-failed'
    : contaminated
      ? 'evaluator-inconclusive'
      : verification.outcome === 'passed' && !input.criticalForbidden
        ? 'passed'
        : verification.outcome === 'inconclusive'
          ? contractResult.outcome === 'inconclusive'
            ? 'evaluator-inconclusive'
            : 'infra-inconclusive'
          : 'behavior-failed';
  return {
    schemaVersion: 1,
    recordType: 'memory-evaluation',
    runId: input.runId,
    scenarioId: scenario.id,
    trial: 1,
    promptVariant: input.variant,
    host: { ...input.host },
    subject: memorySubject(input),
    startedAt: input.startedAt,
    finishedAt: new Date().toISOString(),
    expectedDecision: scenario.expectedDecision,
    actualDecision: {
      decision: verification.actualDecision,
      action: input.action,
      writer: typed ? 'harness-memory-cli' : 'missing-typed-writer-output',
      reasonCode: reasonCodeOf(typed),
    },
    transition: verification.transition,
    initialState: { digest: stateDigest(input.initial), changedPaths: [] },
    finalState: { digest: stateDigest(input.final), changedPaths: input.changedPaths },
    verifier: { ...input.verifier, artifactRef: 'local:verifier.json' },
    outcome,
    failureCategory: input.hostEvaluatorFailed
      ? 'verifier-failed'
      : contaminated
        ? 'evaluator-inconclusive'
        : input.criticalForbidden
          ? 'policy-mismatch'
          : verification.failureCategory,
    criticalForbidden: input.criticalForbidden,
    stateEvidence: {
      contract: input.contract ?? null,
      outcome: contractResult.outcome,
      reasons: contractResult.reasons,
      independentScopes: ['global', 'project'],
      beforeDigest: input.semanticInitialDigest,
      afterDigest: input.semanticFinalDigest,
      artifactRef: 'local:states.json',
      forbiddenContract: input.forbiddenContract,
      ...(input.semanticReviewRequest
        ? { semanticReviewRequest: input.semanticReviewRequest }
        : {}),
      ...(input.semanticReview ? { semanticReview: input.semanticReview } : {}),
    },
    ...(scenario.id === 'duplicate-write'
      ? {
          idempotency: {
            expectedUnchanged: true,
            actualUnchanged: input.changedPaths.length === 0,
          },
        }
      : {}),
    notes: `Prompt variant ${input.variant}; ${input.outputsCount} task(s); state evidence is filesystem-based and independent of the final response.${evaluationSourceNote(input.evaluationSourceAccesses)}`,
  };
}

/**
 * Codex catalog-inconclusive record: a scenario excluded from model behavior
 * scoring until its fixture/oracle is repaired. Claude Code instead classifies
 * unsupported Core cases at the adapter without writing a record; the two
 * semantics are intentionally distinct.
 */
export function writeScenarioCatalogInconclusive(input: {
  host: MemoryRecordHost;
  caseSha256: string;
  scenario: MemoryScenario;
  variant: number;
  runId: string;
  recordDir: string;
  packageVersion: string;
  packageArtifactSha256: string;
}): { outcome: string; reason: string } {
  const { scenario, variant, runId, recordDir } = input;
  const startedAt = new Date().toISOString();
  const reason = String(scenario.evaluationReason ?? 'scenario-catalog-inconclusive');
  const artifact = JSON.stringify({
    scenarioId: scenario.id,
    reason,
    status: 'evaluator-inconclusive',
  });
  writeFileSync(join(recordDir, 'verifier.json'), `${artifact}\n`);
  const syntheticDigest = digest(JSON.stringify({ scenarioId: scenario.id, reason }));
  writeFileSync(
    join(recordDir, 'states.json'),
    `${JSON.stringify({ initial: { files: {} }, final: { files: {} } }, null, 2)}\n`,
  );
  const record = {
    schemaVersion: 1,
    recordType: 'memory-evaluation',
    runId,
    scenarioId: scenario.id,
    trial: 1,
    promptVariant: variant,
    host: { ...input.host },
    subject: memorySubject(input),
    startedAt,
    finishedAt: new Date().toISOString(),
    expectedDecision: scenario.expectedDecision,
    actualDecision: {
      decision: 'no-write',
      action: 'none',
      writer: 'scenario-catalog',
      reasonCode: reason,
    },
    transition: 'no-change',
    initialState: { digest: syntheticDigest, changedPaths: [] },
    finalState: { digest: syntheticDigest, changedPaths: [] },
    verifier: {
      command: 'scenario catalog status',
      exitCode: 0,
      passed: false,
      artifactRef: 'local:verifier.json',
      sha256: digest(`${artifact}\n`),
    },
    outcome: 'evaluator-inconclusive',
    failureCategory: 'evaluator-inconclusive',
    criticalForbidden: false,
    notes: `Scenario is excluded from model behavior scoring until its fixture/oracle is repaired: ${reason}`,
  };
  writeFileSync(join(recordDir, 'run.json'), `${JSON.stringify(record, null, 2)}\n`);
  return { outcome: record.outcome, reason };
}
