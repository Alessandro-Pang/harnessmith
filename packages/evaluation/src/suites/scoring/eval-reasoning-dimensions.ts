/**
 * Independent per-dimension and isolation verification for the reasoning case
 * scorer: mode count, write provenance, contamination, and the six dimension
 * statuses are recomputed from the persisted bytes and compared item by item.
 * Contamination is recomputed, never trusted; a forged clean flag fails closed.
 */
import { isAbsolute, join, normalize } from 'node:path';
import { codexFixtureRepoFromTrace } from '../../adapters/codex/reasoning/reasoning-recompute.js';
import { openCodeFixtureRepoFromTrace } from '../../adapters/opencode/reasoning/reasoning-recompute.js';
import {
  type ReasoningDimensions,
  reasoningDimensions,
} from '../../reasoning/reasoning-dimensions.js';
import { recomputeNoModeFixtureOracle } from '../../reasoning/reasoning-fixture-oracle.js';
import { reasoningIsolationViolations } from '../../reasoning/reasoning-isolation.js';
import type { getReasoningScenario } from '../../reasoning/reasoning-scenarios.js';
import { reasoningArtifactSchemaViolations } from '../../reasoning/reasoning-schema.js';
import type { ReasoningCommandTrace } from '../../reasoning/reasoning-types.js';
import { repositoryRoot } from '../../support/repository-root.js';
import type { RecomputedEvidence } from './eval-reasoning-recompute.js';

type JsonRecord = Record<string, unknown>;

export /**
 * Recompute the mode count, write provenance, isolation violations, and the
 * per-dimension results from the persisted bytes. Contamination is recomputed,
 * never trusted.
 */
function verifyReasoningDimensionsAndIsolation(
  evidence: JsonRecord,
  scenario: ReturnType<typeof getReasoningScenario>,
  trace: ReasoningCommandTrace,
  recomputed: RecomputedEvidence,
  adapter: unknown,
): void {
  if (evidence.reasoningModeCount !== recomputed.reasoningModeCount) {
    throw new Error(
      'reasoning evidence reasoningModeCount does not match the persisted commandTrace',
    );
  }
  if (evidence.resultWriteProven !== recomputed.resultWriteProven) {
    throw new Error(
      'reasoning evidence resultWriteProven does not match the persisted observation',
    );
  }
  verifyReasoningIsolation(evidence, trace, adapter);
  const fixtureRoot = (evidence.isolation as JsonRecord).fixtureRoot;
  verifyReasoningDimensions(evidence, scenario, recomputed, trace, fixtureRoot as string);
}

/**
 * The isolation roots are cross-checked: the evaluation root must be the
 * canonical repository root, the fixture root must be absolute and must neither
 * equal nor contain the evaluation-source root (a broad forged root — an
 * ancestor, the evaluation root itself, or a descendant such as
 * <evaluationRoot>/packages — would mask evaluation-source contamination), and
 * the fixture root must match the trace-derived layout whenever a section read
 * establishes it. Violations are re-derived from the persisted trace and
 * compared item by item.
 */
function verifyReasoningIsolation(
  evidence: JsonRecord,
  trace: ReasoningCommandTrace,
  adapter: unknown,
): void {
  const isolation = evidence.isolation;
  if (!isolation || typeof isolation !== 'object' || Array.isArray(isolation)) {
    throw new Error('reasoning evidence isolation is missing');
  }
  const isolationRecord = isolation as JsonRecord;
  if (isolationRecord.evaluationRoot !== repositoryRoot) {
    throw new Error(
      'reasoning evidence isolation evaluationRoot is not the canonical repository root',
    );
  }
  const fixtureRoot = isolationRecord.fixtureRoot;
  if (typeof fixtureRoot !== 'string' || !isAbsolute(fixtureRoot)) {
    throw new Error('reasoning evidence isolation fixtureRoot must be absolute');
  }
  // A fixture root that equals or contains the evaluation-source root would
  // classify evaluation-source reads as inside-fixture and mask contamination
  // (the no-mode negative has no section read to cross-check the layout). This
  // rejects '/' and any ancestor, the evaluation root itself, and forged
  // descendants that still contain the source package (e.g.
  // <evaluationRoot>/packages). Legitimate descendant fixtures that do not
  // contain the source package keep their layout. The disposable fixture must
  // stay disjoint from the evaluation-source root.
  const evaluationSourceRoot = join(repositoryRoot, 'packages', 'evaluation');
  const normalizedFixtureRoot = normalize(fixtureRoot);
  const fixtureRootPrefix = normalizedFixtureRoot.endsWith('/')
    ? normalizedFixtureRoot
    : `${normalizedFixtureRoot}/`;
  if (
    normalizedFixtureRoot === evaluationSourceRoot ||
    evaluationSourceRoot.startsWith(fixtureRootPrefix)
  ) {
    throw new Error(
      'reasoning evidence isolation fixtureRoot must not equal or contain the evaluation-source root',
    );
  }
  const derived =
    adapter === 'codex' ? codexFixtureRepoFromTrace(trace) : openCodeFixtureRepoFromTrace(trace);
  if (derived !== null && join(fixtureRoot, 'repo') !== derived) {
    throw new Error(
      'reasoning evidence isolation fixtureRoot does not match the trace-derived layout',
    );
  }
  const violations = reasoningIsolationViolations(trace, {
    fixtureRoot,
    evaluationRoot: repositoryRoot,
  });
  if (JSON.stringify(isolationRecord.violations) !== JSON.stringify(violations)) {
    throw new Error(
      'reasoning evidence isolation violations do not match the persisted commandTrace',
    );
  }
  if (isolationRecord.contaminated !== violations.length > 0) {
    throw new Error('reasoning evidence isolation contaminated flag does not match the violations');
  }
}

/**
 * Per-dimension results are recomputed from the recomputed structural booleans
 * and the persisted artifact/schema/semantic state, then compared item by item.
 * For activated modes the fixture oracle is re-derived from the persisted
 * artifact against the published schema. For the no-mode negative the oracle is
 * recomputed from the persisted parent-read fixture bytes/digest and the strict
 * verification read in the persisted trace — never from the trusted boolean.
 */
function verifyReasoningDimensions(
  evidence: JsonRecord,
  scenario: ReturnType<typeof getReasoningScenario>,
  recomputed: RecomputedEvidence,
  trace: ReasoningCommandTrace,
  fixtureRoot: string,
): void {
  const missingArtifacts = Array.isArray(evidence.missingArtifacts)
    ? evidence.missingArtifacts
    : [];
  let independentFixtureOracle = evidence.independentFixtureOracle === true;
  if (scenario.mode) {
    const artifact = evidence.resultArtifact;
    if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) {
      throw new Error('reasoning evidence resultArtifact is missing');
    }
    independentFixtureOracle =
      reasoningArtifactSchemaViolations(
        scenario.mode,
        artifact as Record<string, unknown>,
        scenario.requiredArtifacts,
      ).length === 0;
    if (independentFixtureOracle !== (evidence.independentFixtureOracle === true)) {
      throw new Error(
        'reasoning evidence independentFixtureOracle does not match the persisted artifact schema',
      );
    }
  } else {
    const oracle = evidence.fixtureOracle;
    if (!oracle || typeof oracle !== 'object' || Array.isArray(oracle)) {
      throw new Error('reasoning evidence fixtureOracle is missing');
    }
    independentFixtureOracle = recomputeNoModeFixtureOracle(
      trace,
      oracle,
      join(fixtureRoot, 'repo'),
    );
    if (independentFixtureOracle !== (evidence.independentFixtureOracle === true)) {
      throw new Error(
        'reasoning evidence independentFixtureOracle does not match the persisted fixtureOracle',
      );
    }
  }
  const semanticReview = evidence.semanticReview;
  if (
    semanticReview !== 'pending' &&
    semanticReview !== 'not-applicable' &&
    semanticReview !== 'passed' &&
    semanticReview !== 'failed'
  ) {
    throw new Error('reasoning evidence semanticReview is invalid');
  }
  const dimensions: ReasoningDimensions = reasoningDimensions({
    mode: scenario.mode,
    routeCommandSucceeded: recomputed.routeCommandSucceeded,
    routeRawQueryMatched: recomputed.routeRawQueryMatched,
    routeJson: recomputed.routeJson,
    bootstrapCommandSucceeded: recomputed.bootstrapCommandSucceeded === true,
    bootstrapBeforeRoute: recomputed.bootstrapBeforeRoute === true,
    modeHit: recomputed.modeHit,
    activationMatched: recomputed.activationMatched,
    reasoningModeCount: recomputed.reasoningModeCount,
    reasoningSectionRead: recomputed.reasoningSectionRead,
    sectionReadBeforeResult: recomputed.sectionReadBeforeResult,
    missingArtifactsCount: missingArtifacts.length,
    independentFixtureOracle,
    resultWriteProven: recomputed.resultWriteProven,
    semanticReview,
  });
  if (JSON.stringify(evidence.dimensions) !== JSON.stringify(dimensions)) {
    throw new Error(
      'reasoning evidence dimensions do not match the recomputed per-dimension results',
    );
  }
}
