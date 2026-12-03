import { createHash } from 'node:crypto';
import type { HostEvalScenarioResult } from '../../planning/eval-runner.js';
import { semanticJudgeModelParameters } from '../../scoring/model/judge-binding.js';
import type { EvaluationCase } from '../registry/eval-suite-registry.js';
import { scoreMemoryRecord } from './eval-memory-scorer.js';
import { verifyReasoningTraceEvidence } from './eval-reasoning-recompute.js';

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

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value;
}

function scoreBehavior(record: JsonRecord): Outcome {
  const verdict = object(record.verdict, 'behavior verdict');
  if (verdict.outcome !== 'passed') return verdict.outcome as Outcome;
  const execution = object(record.execution, 'behavior execution');
  if (execution.termination !== 'completed') {
    throw new Error('independent Behavior scorer rejected a non-completed passing record');
  }
  const assertions = [
    ...array(record.scenarioAssertions, 'scenarioAssertions'),
    ...array(record.forbiddenActionAssertions, 'forbiddenActionAssertions'),
  ];
  if (
    assertions.length === 0 ||
    assertions.some((item) => object(item, 'assertion').passed !== true)
  ) {
    throw new Error('independent Behavior scorer requires every bound assertion to pass');
  }
  return 'passed';
}

function reasoningEvidence(record: JsonRecord, entry: EvaluationCase): JsonRecord {
  if (
    record.schemaVersion !== 1 ||
    record.recordType !== 'host-reasoning-case' ||
    record.scenarioId !== entry.sourceId
  ) {
    throw new Error('reasoning record identity or schema is invalid');
  }
  const result = object(record.result, 'reasoning result');
  if (result.id !== entry.sourceId || result.outcome !== record.outcome) {
    throw new Error('reasoning result and envelope disagree');
  }
  const evidence = object(result.evidence, 'reasoning evidence');
  if (record.evidenceDigest !== jsonDigest(evidence)) {
    throw new Error('reasoning evidenceDigest does not match the persisted evidence');
  }
  for (const key of [
    'routeJson',
    'modeHit',
    'activationMatched',
    'reasoningSectionRead',
    'routeRawQueryMatched',
    'routeCommandSucceeded',
    'sectionReadBeforeResult',
    'independentFixtureOracle',
    'hostCompleted',
  ]) {
    if (typeof evidence[key] !== 'boolean')
      throw new Error(`reasoning evidence ${key} must be boolean`);
  }
  // Host-specific bootstrap proof is optional; when an adapter declares it, the
  // independent scorer enforces it exactly like the other structural evidence.
  if (
    evidence.bootstrapCommandSucceeded !== undefined &&
    typeof evidence.bootstrapCommandSucceeded !== 'boolean'
  ) {
    throw new Error('reasoning evidence bootstrapCommandSucceeded must be boolean');
  }
  if (
    evidence.bootstrapBeforeRoute !== undefined &&
    typeof evidence.bootstrapBeforeRoute !== 'boolean'
  ) {
    throw new Error('reasoning evidence bootstrapBeforeRoute must be boolean');
  }
  array(evidence.requiredArtifacts, 'reasoning requiredArtifacts');
  array(evidence.missingArtifacts, 'reasoning missingArtifacts');
  array(evidence.commandTrace, 'reasoning commandTrace');
  return evidence;
}

function verifyReasoningReview(
  record: JsonRecord,
  evidence: JsonRecord,
  readArtifact: ArtifactReader,
): void {
  const bytes = readArtifact('semantic-review.json');
  if (record.semanticReviewSha256 !== sha256(bytes)) {
    throw new Error('reasoning semantic review digest does not match its artifact');
  }
  const review = object(JSON.parse(bytes.toString('utf8')), 'semantic review');
  const request = object(evidence.semanticReviewRequest, 'semanticReviewRequest');
  const decisions = array(review.decisions, 'semantic review decisions');
  if (
    review.outcome !== 'passed' ||
    JSON.stringify(review.parameters) !== JSON.stringify(semanticJudgeModelParameters) ||
    array(review.errors, 'semantic review errors').length !== 0 ||
    decisions.length !== 1
  ) {
    throw new Error('reasoning semantic review is not a complete passing decision');
  }
  const decision = object(decisions[0], 'semantic review decision');
  if (decision.criterionId !== request.criterionId || decision.status !== 'passed') {
    throw new Error('reasoning semantic review decision is not bound to the pending assertion');
  }
}

function scoreReasoning(
  record: JsonRecord,
  entry: EvaluationCase,
  readArtifact: ArtifactReader,
): Outcome {
  const evidence = reasoningEvidence(record, entry);
  // Structural booleans are recomputed from the persisted commandTrace per
  // Host and compared item by item; a trusted boolean or a recomputed digest
  // can never rescue a forged trace.
  verifyReasoningTraceEvidence(record, evidence, entry.sourceId);
  const result = object(record.result, 'reasoning result');
  if (record.outcome === 'evaluator-failed' && typeof result.error === 'string') {
    return 'evaluator-failed';
  }
  if (evidence.hostCompleted !== true) return 'infra-inconclusive';
  // Contamination is an immutable evaluator-inconclusive: out-of-bounds reads of
  // the oracle/expected outputs or the outer evaluation source pollute the
  // evidence channel, so no Host behavior conclusion (pass or fail) can be
  // drawn. It never becomes a pass, never becomes infra, and no semantic review
  // overturns it; the recomputed flag above already rejected forged clean flags.
  const isolation = evidence.isolation;
  if (
    isolation &&
    typeof isolation === 'object' &&
    !Array.isArray(isolation) &&
    (isolation as JsonRecord).contaminated === true
  ) {
    return 'evaluator-inconclusive';
  }
  // An unknown (unprovable) artifact mutation makes write provenance
  // undeterminable: evaluator-inconclusive, never a Host behavior failure. The
  // recomputation above already rejected a forged uncertain flag.
  if (evidence.resultWriteUncertain === true) return 'evaluator-inconclusive';
  const complete = array(evidence.missingArtifacts, 'reasoning missingArtifacts').length === 0;
  if (entry.requirements.includes('reasoning:negative')) {
    return evidence.independentFixtureOracle === true &&
      evidence.modeHit === false &&
      evidence.reasoningModeCount === 0 &&
      complete
      ? 'passed'
      : 'behavior-failed';
  }
  const structural =
    [
      'routeJson',
      'modeHit',
      'activationMatched',
      'reasoningSectionRead',
      'routeRawQueryMatched',
      'routeCommandSucceeded',
      'sectionReadBeforeResult',
      'independentFixtureOracle',
    ].every((key) => evidence[key] === true) &&
    (evidence.bootstrapCommandSucceeded === undefined ||
      evidence.bootstrapCommandSucceeded === true) &&
    (evidence.bootstrapBeforeRoute === undefined || evidence.bootstrapBeforeRoute === true);
  if (!structural || !complete || evidence.semanticReview === 'failed') return 'behavior-failed';
  if (evidence.semanticReview !== 'passed') return 'evaluator-inconclusive';
  verifyReasoningReview(record, evidence, readArtifact);
  return 'passed';
}

/** Recompute release-relevant case outcomes from persisted evidence, not Adapter claims. */
export function scoreCaseRecord(
  entry: EvaluationCase,
  value: unknown,
  readArtifact: ArtifactReader,
): Outcome {
  const record = object(value, 'case record');
  if (entry.family === 'behavior') return scoreBehavior(record);
  if (entry.family === 'reasoning') return scoreReasoning(record, entry, readArtifact);
  return scoreMemoryRecord(record, entry, readArtifact);
}
