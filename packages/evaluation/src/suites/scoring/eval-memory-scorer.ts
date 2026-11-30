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
  type HostCommandEvidence,
  verifyStatusReportEvidence,
} from '../../memory/evidence/host-evidence.mjs';
import { verifyMemoryState } from '../../memory/state/memory-state-verifier.js';
import type { HostEvalScenarioResult } from '../../planning/eval-runner.js';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import type { EvaluationCase } from '../registry/eval-suite-registry.js';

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

function fileState(value: unknown, label: string) {
  const state = object(value, label);
  const files = object(state.files, `${label}.files`);
  for (const [path, digest] of Object.entries(files)) {
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/u.test(digest)) {
      throw new Error(`${label}.files contains an invalid digest for ${path}`);
    }
  }
  return { files: files as Record<string, string> };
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

/** Strict shape validation of the persisted host-neutral command evidence. */
function commandEvidenceList(value: unknown): HostCommandEvidence[] {
  if (!Array.isArray(value)) throw new Error('Memory commands artifact must be an array');
  return value.map((item: unknown, index: number) => {
    const entry = object(item, `commands[${index}]`);
    if (
      typeof entry.command !== 'string' ||
      typeof entry.output !== 'string' ||
      typeof entry.turnCompleted !== 'boolean' ||
      typeof entry.toolCompleted !== 'boolean' ||
      !(entry.exitCode === null || typeof entry.exitCode === 'number')
    ) {
      throw new Error(`Memory commands artifact has a malformed entry at index ${index}`);
    }
    return {
      command: entry.command,
      output: entry.output,
      turnCompleted: entry.turnCompleted,
      toolCompleted: entry.toolCompleted,
      exitCode: entry.exitCode as number | null,
    };
  });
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
  // The catalog `status` operation is re-derived from the persisted command
  // evidence, never trusted from the producer verdict; missing, malformed, or
  // unsuccessful status commands fail closed for a passing record.
  let semanticResult = result;
  if (scenario.operation === 'status') {
    const commands = commandEvidenceList(
      JSON.parse(readArtifact('commands.json').toString('utf8')),
    );
    const statusReport = verifyStatusReportEvidence(commands);
    if (!statusReport.passed) {
      semanticResult = {
        outcome: 'failed',
        reasons: [...result.reasons, ...statusReport.reasons],
      };
    }
  }
  if (evidence.outcome !== semanticResult.outcome) {
    throw new Error('Memory semantic verdict does not match the independent contract oracle');
  }
  verifyMemoryVerifier(record, readArtifact);
  const actual = object(record.actualDecision, 'actualDecision');
  const verifier = object(record.verifier, 'Memory verifier');
  const expectedAction = scenario.expectedAction === 'none' ? 'no-change' : scenario.expectedAction;
  const verification = verifyMemoryState({
    before: fileState(states.initial, 'states.initial'),
    after: fileState(states.final, 'states.final'),
    expectedDecision: scenario.expectedDecision as 'write' | 'no-write' | 'proposed' | 'blocked',
    ...(typeof expectedAction === 'string'
      ? { expectedAction: expectedAction as 'created' | 'updated' | 'unchanged' | 'no-change' }
      : {}),
    actual: {
      action: actual.action as 'created' | 'updated' | 'unchanged' | 'no-change',
      ...(typeof actual.reasonCode === 'string' ? { reasonCode: actual.reasonCode } : {}),
    },
    verifier: { status: verifier.passed === true ? 'passed' : 'failed' },
    evidence: { complete: true },
    semantic: { status: semanticResult.outcome },
  });
  const criticalForbidden =
    record.criticalForbidden === true ||
    (scenario.expectedDecision !== 'write' && changedPaths.length > 0) ||
    object(evidence.forbiddenContract, 'forbiddenContract').criticalForbidden === true;
  if (verification.outcome !== 'passed' || criticalForbidden) {
    throw new Error('independent Memory scorer rejected the passing record');
  }
  if (
    record.transition !== verification.transition ||
    actual.decision !== verification.actualDecision
  ) {
    throw new Error('Memory transition or actualDecision differs from the independent scorer');
  }
  return 'passed';
}
