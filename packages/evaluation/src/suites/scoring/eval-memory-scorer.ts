import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMemoryCheckOutput } from '../../memory/contract/memory-check-verifier.js';
import {
  type MemoryContract,
  type MemoryContractState,
  verifyMemoryContract,
} from '../../memory/contract/memory-contract-verifier.js';
import {
  fixtureIdentityFromStates,
  rederiveFixtureBoundReportResults,
} from '../../memory/evidence/fixture-identity.js';
import {
  memoryOperationRequiresCommand,
  verifyOperationCommandEvidence,
} from '../../memory/evidence/host-evidence.mjs';
import { rederiveRecallBehaviorResult } from '../../memory/evidence/recall-behavior-binding.js';
import type { HostEvalScenarioResult } from '../../planning/eval-runner.js';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import type { EvaluationCase } from '../registry/eval-suite-registry.js';
import { readCommandEvidence, readLedgerCommandEvidence } from './eval-memory-command-evidence.js';
import { fileState, rederiveStateVerification } from './eval-memory-state-rederive.js';

type JsonRecord = Record<string, unknown>;
type Outcome = HostEvalScenarioResult['outcome'];
type ArtifactReader = (path: string) => Buffer;

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const jsonDigest = (value: unknown) => sha256(JSON.stringify(value));

function object(value: unknown, label: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as JsonRecord;
}

function memoryCatalog(entry: EvaluationCase): JsonRecord {
  const path = join(repositoryRoot, 'packages/evaluation/catalog/memory/scenarios.v1.json');
  const catalog = JSON.parse(readFileSync(path, 'utf8')) as { scenarios: JsonRecord[] };
  const scenario = catalog.scenarios.find((item) => item.id === entry.sourceId);
  if (!scenario) throw new Error(`Unknown Memory scenario ${entry.sourceId}`);
  return scenario;
}

function verifyStateDigests(record: JsonRecord, states: JsonRecord): string[] {
  const initial = fileState(states.initial, 'states.initial');
  const final = fileState(states.final, 'states.final');
  const stateDigest = (state: { files: Record<string, string> }) =>
    sha256(JSON.stringify(Object.entries(state.files).sort()));
  const initialRecord = object(record.initialState, 'initialState');
  const finalRecord = object(record.finalState, 'finalState');
  if (initialRecord.digest !== stateDigest(initial) || finalRecord.digest !== stateDigest(final)) {
    throw new Error('Memory state digest does not match states.json');
  }
  const changedPaths = [...new Set([...Object.keys(initial.files), ...Object.keys(final.files)])]
    .filter((path) => initial.files[path] !== final.files[path])
    .sort();
  if (JSON.stringify(finalRecord.changedPaths) !== JSON.stringify(changedPaths)) {
    throw new Error('Memory changedPaths do not match states.json');
  }
  return changedPaths;
}

function semanticState(value: unknown, label: string): MemoryContractState {
  const state = object(value, label);
  return {
    global: object(state.global, `${label}.global`) as Record<string, string>,
    project: object(state.project, `${label}.project`) as Record<string, string>,
  };
}

function verifySemanticState(record: JsonRecord, states: JsonRecord) {
  const evidence = object(record.stateEvidence, 'stateEvidence');
  const before = semanticState(states.semanticInitial, 'states.semanticInitial');
  const after = semanticState(states.semanticFinal, 'states.semanticFinal');
  if (evidence.beforeDigest !== jsonDigest(before) || evidence.afterDigest !== jsonDigest(after)) {
    throw new Error('Memory semantic state digest does not match states.json');
  }
  const contract =
    evidence.contract === null || evidence.contract === undefined
      ? undefined
      : (object(evidence.contract, 'stateEvidence.contract') as unknown as MemoryContract);
  const result = verifyMemoryContract({ before, after, ...(contract ? { contract } : {}) });
  return { evidence, result };
}

function verifyMemoryVerifier(record: JsonRecord, readArtifact: ArtifactReader): void {
  const verifier = object(record.verifier, 'Memory verifier');
  const bytes = readArtifact('verifier.json');
  if (verifier.sha256 !== sha256(bytes)) throw new Error('Memory verifier digest mismatch');
  const captured = object(JSON.parse(bytes.toString('utf8')), 'Memory verifier artifact');
  const passed =
    typeof captured.status === 'number' &&
    typeof captured.stdout === 'string' &&
    parseMemoryCheckOutput(captured.status, captured.stdout);
  if (verifier.passed !== passed) throw new Error('Memory verifier outcome was not recomputed');
}

export function scoreMemoryRecord(
  record: JsonRecord,
  entry: EvaluationCase,
  readArtifact: ArtifactReader,
): Outcome {
  if (record.outcome !== 'passed') return record.outcome as Outcome;
  const scenario = memoryCatalog(entry);
  if (record.expectedDecision !== scenario.expectedDecision) {
    throw new Error('Memory expectedDecision differs from the catalog');
  }
  const states = object(
    JSON.parse(readArtifact('states.json').toString('utf8')),
    'Memory states artifact',
  );
  const changedPaths = verifyStateDigests(record, states);
  const { evidence, result } = verifySemanticState(record, states);
  // Command evidence is re-derived from the persisted artifact for every operational
  // scenario, never trusted from the producer verdict. An absent artifact means no
  // command evidence (operational gates fail closed); a malformed artifact still throws.
  const operationScenario = scenario as {
    expectedDecision: string;
    expectedAction?: string;
    operation?: string;
  };
  const commands = readCommandEvidence(
    readArtifact,
    memoryOperationRequiresCommand(operationScenario),
  );
  // Fixture-ledger evidence is authoritative when persisted: the scorer re-derives
  // the real attested invocations from invocations.json (identical bytes to the
  // producer) and fails closed on any attestation/shape violation. An absent
  // artifact keeps the strict text evidence path unchanged (never widened).
  const oracleCommands = readLedgerCommandEvidence(readArtifact, commands);
  const operationFixture =
    states.fixture === undefined ? undefined : fixtureIdentityFromStates(states);
  // The status store binding and cross-session recall gates are recomputed from the
  // persisted fixture/recall identity and the saved command evidence, identical to the
  // producer; a wrong-store report or an empty/unrelated/first-turn search fails closed.
  let semanticResult = rederiveFixtureBoundReportResults(scenario, states, oracleCommands, result);
  const operationEvidence = verifyOperationCommandEvidence(
    operationScenario,
    oracleCommands,
    operationFixture,
  );
  if (!operationEvidence.passed) {
    semanticResult = {
      outcome: 'failed',
      reasons: [...semanticResult.reasons, ...operationEvidence.reasons],
    };
  }
  // The recall behavior gate is recomputed from the persisted reply evidence and its
  // trusted semantic judge review; a search hit alone can never score as behavior.
  if (scenario.id === 'cross-session-recall') {
    semanticResult = rederiveRecallBehaviorResult(
      scenario,
      entry.promptVariant ?? 0,
      evidence,
      states,
      readArtifact,
      semanticResult,
    );
  }
  if (evidence.outcome !== semanticResult.outcome) {
    throw new Error('Memory semantic verdict does not match the independent contract oracle');
  }
  verifyMemoryVerifier(record, readArtifact);
  const { verification, action } = rederiveStateVerification(
    record,
    scenario,
    states,
    semanticResult,
    oracleCommands,
    changedPaths,
  );
  const criticalForbidden =
    record.criticalForbidden === true ||
    (scenario.expectedDecision !== 'write' && changedPaths.length > 0) ||
    object(evidence.forbiddenContract, 'forbiddenContract').criticalForbidden === true;
  if (verification.outcome !== 'passed' || criticalForbidden) {
    throw new Error('independent Memory scorer rejected the passing record');
  }
  // Exact-compare the record's claim with the independently re-derived typed
  // action/decision/transition; a forged action (e.g. created over an unchanged-only
  // ledger) can never stand in for the producer's real typed observation.
  const actual = object(record.actualDecision, 'actualDecision');
  if (
    record.transition !== verification.transition ||
    actual.action !== action ||
    actual.decision !== verification.actualDecision
  ) {
    throw new Error('Memory transition or actualDecision differs from the independent scorer');
  }
  return 'passed';
}
