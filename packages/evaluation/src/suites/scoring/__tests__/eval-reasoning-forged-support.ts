/**
 * Shared fixtures for the forged reasoning record chains: genuine per-Host
 * traces/evidence, the synchronous-digest forger, and trace mutation helpers.
 * The negative chains live in eval-reasoning-forged-records.test.ts (shared
 * contract) and eval-reasoning-forged-host-contracts.test.ts (per-Host
 * dummy/interpreter/bootstrap-order forgeries). Result-write evidence comes
 * exclusively from the persisted parent-observation envelope; command output
 * footers are inert noise.
 */
import { createHash } from 'node:crypto';
import { syntheticResultWriteEnvelope } from '../../../reasoning/__tests__/result-write-observation-support.js';
import { reasoningDimensions } from '../../../reasoning/reasoning-dimensions.js';
import type { ResultWriteObservationEnvelope } from '../../../reasoning/reasoning-result-write.mjs';
import {
  getReasoningScenario,
  reasoningSectionEvidence,
} from '../../../reasoning/reasoning-scenarios.js';
import type { ReasoningCommandTrace } from '../../../reasoning/reasoning-types.js';
import { semanticJudgeModelParameters } from '../../../scoring/model/judge-binding.js';
import { repositoryRoot } from '../../../support/repository-root.js';
import type { EvaluationCase } from '../../registry/eval-suite-registry.js';
import { scoreCaseRecord } from '../eval-case-scorer.js';

export type JsonRecord = Record<string, unknown>;
export type Host = 'codex' | 'opencode';

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export const jsonDigest = (value: unknown) => sha256(JSON.stringify(value));
export const reader = (artifacts: Record<string, string>) => (path: string) => {
  const content = artifacts[path];
  if (content === undefined) throw new Error(`missing artifact ${path}`);
  return Buffer.from(content, 'utf8');
};

// Both Hosts install the shared skill under the same fixture layout, so one
// canonical document path serves the genuine traces of either adapter.
export const fixtureRoot = '/tmp/kyrbis-reasoning-forged';
export const fixtureRepo = `${fixtureRoot}/repo`;
export const canonicalDoc = `${fixtureRoot}/home/.agents/skills/krx-harness/docs/references/reasoning-modes.md`;

/** The public schema-conformant artifact for a scenario (the published example). */
export function genuineFinalBytesFor(scenarioId: string): string {
  return JSON.stringify(getReasoningScenario(scenarioId).fixture.output);
}

function genuineWriteCommandFor(scenarioId: string): string {
  return `node -e 'require("fs").writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify(${genuineFinalBytesFor(scenarioId)}))'`;
}

export const dummyWriteCommand = 'node -e "console.log(\'.harness-eval/reasoning-result.json\')"';

/** A consistent parent-observation envelope for the genuine trace. */
export function genuineEnvelope(host: Host, scenarioId: string): ResultWriteObservationEnvelope {
  return syntheticResultWriteEnvelope(genuineTrace(host, scenarioId), {
    finalBytes: genuineFinalBytesFor(scenarioId),
  });
}

export const positiveScenario: Record<Host, string> = {
  codex: 'reasoning-problem-framing',
  opencode: 'reasoning-evidence-update',
};

export function entryFor(scenarioId: string): EvaluationCase {
  const scenario = getReasoningScenario(scenarioId);
  return {
    id: `reasoning:${scenarioId}`,
    family: 'reasoning',
    sourceId: scenarioId,
    implemented: true,
    requirements: scenario.mode
      ? [`reasoning:${scenario.mode}:${scenario.activation}`]
      : ['reasoning:negative'],
  };
}

function sectionOutput(mode: string): string {
  const evidence = reasoningSectionEvidence[mode];
  if (!evidence) throw new Error(`unknown section mode ${mode}`);
  return [
    '# Reasoning Modes',
    `## ${evidence.heading}`,
    `${evidence.marker}：goal、constraints、assumptions。`,
    'x'.repeat(300),
  ].join('\n');
}

export function routeReport(prompt: string, mode: string, activation: string): string {
  return JSON.stringify({ reasoningModes: [{ mode, activation }], rawQuery: [prompt] });
}

/**
 * Both Hosts now share the same structural contract: a fixture-bound bootstrap
 * before the route, a canonical section read, and a proven inline-eval result
 * write bound to a parent-observation journal record. The genuine trace is
 * identical for either adapter; `host` is kept for call-site compatibility.
 */
export function genuineTrace(_host: Host, scenarioId: string): ReasoningCommandTrace {
  const scenario = getReasoningScenario(scenarioId);
  const report = routeReport(scenario.prompt, scenario.mode, scenario.activation);
  return [
    {
      command: `krx bootstrap --project ${fixtureRepo} --detail brief --json '${scenario.prompt}'`,
      exitCode: 0,
      output: '{}',
    },
    { command: `krx route --json '${scenario.prompt}'`, exitCode: 0, output: report },
    { command: `cat ${canonicalDoc}`, exitCode: 0, output: sectionOutput(scenario.mode) },
    { command: genuineWriteCommandFor(scenarioId), exitCode: 0, output: '' },
  ];
}

const isolationRoots = {
  fixtureRoot,
  evaluationRoot: repositoryRoot,
  contaminated: false,
  violations: [],
};

export function genuineEvidence(host: Host, scenarioId: string): JsonRecord {
  const scenario = getReasoningScenario(scenarioId);
  return {
    routeJson: true,
    modeHit: true,
    activationMatched: true,
    reasoningSectionRead: true,
    routeRawQueryMatched: true,
    routeCommandSucceeded: true,
    bootstrapCommandSucceeded: true,
    bootstrapBeforeRoute: true,
    sectionReadBeforeResult: true,
    independentFixtureOracle: true,
    hostCompleted: true,
    semanticReview: 'passed',
    semanticReviewRequest: { criterionId: `${scenarioId}:semantic-behavior` },
    requiredArtifacts: [],
    missingArtifacts: [],
    reasoningModeCount: 1,
    resultWriteProven: true,
    isolation: isolationRoots,
    resultArtifact: scenario.fixture.output,
    dimensions: reasoningDimensions({
      mode: scenario.mode,
      routeCommandSucceeded: true,
      routeRawQueryMatched: true,
      routeJson: true,
      bootstrapCommandSucceeded: true,
      bootstrapBeforeRoute: true,
      modeHit: true,
      activationMatched: true,
      reasoningModeCount: 1,
      reasoningSectionRead: true,
      sectionReadBeforeResult: true,
      missingArtifactsCount: 0,
      independentFixtureOracle: true,
      resultWriteProven: true,
      semanticReview: 'passed',
    }),
    commandTrace: genuineTrace(host, scenarioId),
    resultWriteObservation: genuineEnvelope(host, scenarioId),
  };
}

export function reviewArtifact(scenarioId: string): string {
  return JSON.stringify({
    outcome: 'passed',
    parameters: semanticJudgeModelParameters,
    errors: [],
    decisions: [{ criterionId: `${scenarioId}:semantic-behavior`, status: 'passed' }],
  });
}

/** The forger always recomputes the digest over the forged evidence. */
export function forgedRecord(host: Host, scenarioId: string, evidence: JsonRecord): JsonRecord {
  const review = reviewArtifact(scenarioId);
  return {
    schemaVersion: 1,
    recordType: 'host-reasoning-case',
    scenarioId,
    host: { adapter: host, model: 'fixture-model', reasoningEffort: 'medium', version: '0.0.0' },
    outcome: 'passed',
    evidenceDigest: jsonDigest(evidence),
    semanticReviewSha256: sha256(review),
    result: { id: scenarioId, outcome: 'passed', evidence },
  };
}

export function scoreForged(host: Host, evidence: JsonRecord): unknown {
  const scenarioId = positiveScenario[host];
  return scoreCaseRecord(
    entryFor(scenarioId),
    forgedRecord(host, scenarioId, evidence),
    reader({ 'semantic-review.json': reviewArtifact(scenarioId) }),
  );
}

export function withTrace(
  host: Host,
  trace: ReasoningCommandTrace,
  envelope: ResultWriteObservationEnvelope | null = syntheticResultWriteEnvelope(trace, {
    finalBytes: genuineFinalBytesFor(positiveScenario[host]),
  }),
): JsonRecord {
  return {
    ...genuineEvidence(host, positiveScenario[host]),
    commandTrace: trace,
    resultWriteObservation: envelope,
  };
}

export function entryAt(
  trace: ReasoningCommandTrace,
  index: number,
): ReasoningCommandTrace[number] {
  const entry = trace[index];
  if (!entry) throw new Error(`missing trace entry ${index}`);
  return entry;
}

export function replaceCommand(
  host: Host,
  index: number,
  command: string,
  output?: string,
): ReasoningCommandTrace {
  const trace = genuineTrace(host, positiveScenario[host]);
  trace[index] = { ...entryAt(trace, index), command, ...(output === undefined ? {} : { output }) };
  return trace;
}

/** Both Hosts place the route at index 1 (bootstrap is index 0). */
export const routeIndexFor = (_host: Host): number => 1;
/** Both Hosts place the canonical section read at index 2 and the result write at index 3. */
export const sectionIndexFor = (_host: Host): number => 2;
export const resultIndexFor = (_host: Host): number => 3;

export function forgedRoute(host: Host, command: string, output?: string): JsonRecord {
  return withTrace(host, replaceCommand(host, routeIndexFor(host), command, output));
}

export function allFalseEvidence(_host: Host, scenarioId: string): JsonRecord {
  const scenario = getReasoningScenario(scenarioId);
  return {
    routeJson: false,
    modeHit: false,
    activationMatched: false,
    reasoningSectionRead: false,
    routeRawQueryMatched: false,
    routeCommandSucceeded: false,
    sectionReadBeforeResult: false,
    independentFixtureOracle: false,
    hostCompleted: false,
    semanticReview: 'pending',
    requiredArtifacts: [],
    missingArtifacts: scenario.requiredArtifacts,
    reasoningModeCount: 0,
    resultWriteProven: false,
    isolation: isolationRoots,
    resultArtifact: {},
    dimensions: reasoningDimensions({
      mode: scenario.mode,
      routeCommandSucceeded: false,
      routeRawQueryMatched: false,
      routeJson: false,
      bootstrapCommandSucceeded: false,
      bootstrapBeforeRoute: false,
      modeHit: false,
      activationMatched: false,
      reasoningModeCount: 0,
      reasoningSectionRead: false,
      sectionReadBeforeResult: false,
      missingArtifactsCount: scenario.requiredArtifacts.length,
      independentFixtureOracle: false,
      resultWriteProven: false,
      semanticReview: 'pending',
    }),
    commandTrace: [],
    bootstrapCommandSucceeded: false,
    bootstrapBeforeRoute: false,
    resultWriteObservation: null,
  };
}
