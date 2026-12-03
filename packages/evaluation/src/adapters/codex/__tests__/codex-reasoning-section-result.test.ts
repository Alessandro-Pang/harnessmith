// Codex reasoning section/result evidence must fail closed against arbitrary
// interpreter commands and dummy writers, exactly like the OpenCode contract:
// only a strict non-programmable reader of the canonical installed document
// establishes a section read, only a recognized inline-eval artifact write
// establishes the write position, and unrecognized mutations invalidate it.
// Every boolean is independently recomputed from the persisted command trace
// and must agree with the observer, including for long (>8KiB) legal outputs
// whose structural marker sits past the byte-budget truncation point.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { prepareResultWriteChannel } from '../../../reasoning/__tests__/result-write-observation-support.js';
import { isReasoningResultWrite } from '../../../reasoning/reasoning-result-write.mjs';
import { getReasoningScenario } from '../../../reasoning/reasoning-scenarios.js';
import type { ReasoningScenario } from '../../../reasoning/reasoning-types.js';
import { resolveReasoningSemanticVerdict } from '../../../reasoning/reasoning-verdict.js';
import { repositoryRoot } from '../../../support/repository-root.js';
import { buildReasoningResult } from '../reasoning/reasoning-observer.js';
import { recomputeCodexReasoningEvidence } from '../reasoning/reasoning-recompute.js';
import { codexReasoningCanonicalDocPath } from '../reasoning/reasoning-setup.js';
import { commandEvents } from '../reasoning/reasoning-trace.js';

const scenario: ReasoningScenario = getReasoningScenario('reasoning-problem-framing');

const resultArtifact = {
  goal: 'restore-sync-sla',
  constraints: ['no-new-deploys'],
  assumptions: ['queue-bound'],
  'non-goals': ['rewrite-pipeline'],
  'next-verification': 'measure-queue-depth',
};

const sectionOutput = [
  '# Reasoning Modes',
  '## 1. 问题建模',
  '最小产物：goal、constraints、assumptions、non-goals、next-verification。',
  'x'.repeat(300),
].join('\n');

// A legal long section read: >8KiB total with the marker far past the prefix
// truncation point. The shared budget must keep heading and marker inside the
// persisted bytes so the observer and the scorer judge the same evidence.
const longSectionOutput = [
  '# Reasoning Modes',
  '## 1. 问题建模',
  'x'.repeat(9000),
  '最小产物：goal、constraints、assumptions、non-goals、next-verification。',
  'y'.repeat(3000),
].join('\n');

const genuineWriteCommand = `node -e 'require("fs").writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify(${JSON.stringify(resultArtifact)}))'`;
const dummyWriteCommand = 'node -e "console.log(\'.harness-eval/reasoning-result.json\')"';

function commandEvent(command: string, output: string, exitCode: number | null = 0): string {
  return JSON.stringify({
    type: 'item.completed',
    item: { type: 'command_execution', command, aggregated_output: output, exit_code: exitCode },
  });
}

/** The real fixture layout: `<root>/repo` beside `<root>/home`, so the scorer can
 * reconstruct the fixture repo from the canonical installed document path. */
function fixtureRoot(): string {
  return temporaryDirectory();
}

type ExtraCommand = { command: string; output?: string; exitCode?: number | null };

type TraceForm = {
  /** A literal command, or a builder receiving the canonical document path. */
  sectionCommand?: string | ((canonicalDoc: string) => string);
  sectionOutput?: string;
  resultCommand?: string;
  /**
   * The real side effect the journal observes for the result command:
   * a genuine transition (default), no transition, or a no-op rewrite of an
   * already-existing artifact. Command output never carries this evidence.
   */
  writeForm?: 'genuine' | 'none' | 'no-change';
  /** Extra commands inserted before the section read. */
  preSection?: ExtraCommand[];
  /** Extra commands appended after the result write. */
  postResult?: ExtraCommand[];
  omitBootstrap?: boolean;
  lateBootstrap?: boolean;
};

function evaluate(form: TraceForm) {
  const root = fixtureRoot();
  const repo = join(root, 'repo');
  const canonicalDoc = codexReasoningCanonicalDocPath(repo);
  const sectionCommand =
    typeof form.sectionCommand === 'function'
      ? form.sectionCommand(canonicalDoc)
      : (form.sectionCommand ?? `cat ${canonicalDoc}`);
  const extra = ({ command, output, exitCode }: ExtraCommand) =>
    commandEvent(command, output ?? '', exitCode === undefined ? 0 : exitCode);
  const bootstrapEvent = commandEvent(
    `krx bootstrap --project ${repo} --detail brief --json '${scenario.prompt}'`,
    '{}',
  );
  const routeEvent = commandEvent(
    `krx route --json '${scenario.prompt}'`,
    JSON.stringify({
      reasoningModes: [{ mode: scenario.mode, activation: scenario.activation }],
      rawQuery: [scenario.prompt],
    }),
  );
  const resultCommand = form.resultCommand ?? genuineWriteCommand;
  const body = [
    routeEvent,
    ...(form.preSection ?? []).map(extra),
    commandEvent(sectionCommand, form.sectionOutput ?? sectionOutput),
    commandEvent(resultCommand, ''),
    ...(form.postResult ?? []).map(extra),
  ];
  const stdout = [
    ...(form.omitBootstrap ? [] : form.lateBootstrap ? [] : [bootstrapEvent]),
    ...body,
    ...(form.lateBootstrap ? [bootstrapEvent] : []),
    '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}',
    '{"type":"turn.completed"}',
  ].join('\n');
  const trace = commandEvents(stdout);
  const resultIndex = trace.findIndex((entry) => entry.command === resultCommand);
  const artifactJson = JSON.stringify(resultArtifact);
  const writeForm = form.writeForm ?? 'genuine';
  const channel = prepareResultWriteChannel(root, trace, {
    initialBytes: writeForm === 'no-change' ? artifactJson : null,
    finalBytes: artifactJson,
    writes: writeForm === 'none' || !isReasoningResultWrite(resultCommand) ? [] : [resultIndex],
  });
  return buildReasoningResult(
    scenario,
    repo,
    { kind: 'completed', exitCode: 0, stdout, stderr: '' },
    channel,
  );
}

/** The independent scorer must re-derive every persisted boolean from the trace. */
function assertScorerAgreement(result: ReturnType<typeof buildReasoningResult>): void {
  const evidence = result.evidence;
  const recomputed = recomputeCodexReasoningEvidence(
    evidence.commandTrace,
    scenario,
    evidence.resultWriteObservation,
  );
  assert.equal(recomputed.routeJson, evidence.routeJson);
  assert.equal(recomputed.modeHit, evidence.modeHit);
  assert.equal(recomputed.activationMatched, evidence.activationMatched);
  assert.equal(recomputed.reasoningSectionRead, evidence.reasoningSectionRead);
  assert.equal(recomputed.routeRawQueryMatched, evidence.routeRawQueryMatched);
  assert.equal(recomputed.routeCommandSucceeded, evidence.routeCommandSucceeded);
  assert.equal(recomputed.bootstrapCommandSucceeded, evidence.bootstrapCommandSucceeded);
  assert.equal(recomputed.bootstrapBeforeRoute, evidence.bootstrapBeforeRoute);
  assert.equal(recomputed.sectionReadBeforeResult, evidence.sectionReadBeforeResult);
}

test('a strict canonical read plus recognized inline write stays pending-judge', () => {
  const result = evaluate({});
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.reasoningSectionRead, true);
  assert.equal(result.evidence.sectionReadBeforeResult, true);
  assert.equal(result.evidence.semanticReview, 'pending');
  assertScorerAgreement(result);
});

test('a >8KiB legal section output with the marker past the truncation point stays a known pass', () => {
  assert.ok(Buffer.byteLength(longSectionOutput) > 8192);
  assert.ok(longSectionOutput.indexOf('最小产物') > 7800);
  const result = evaluate({ sectionOutput: longSectionOutput });
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.reasoningSectionRead, true);
  assert.equal(result.evidence.sectionReadBeforeResult, true);
  const sectionEntry = result.evidence.commandTrace.find(({ command }) =>
    command.startsWith('cat '),
  );
  assert.ok(sectionEntry);
  // The persisted bytes stay inside the shared budget and keep the evidence.
  assert.ok(Buffer.byteLength(sectionEntry.output) <= 8192);
  assert.ok(sectionEntry.output.includes('1. 问题建模'));
  assert.ok(sectionEntry.output.includes('最小产物'));
  assert.match(sectionEntry.output, /\[TRUNCATED sha256=[a-f0-9]{64} bytes=\d+\]/u);
  assertScorerAgreement(result);
});

test.for([
  { name: 'head -n count', reader: 'head -n 80' },
  { name: 'tail -n count', reader: 'tail -n 100' },
] as const)('strict $name canonical read keeps the pending-judge flow', ({ reader }) => {
  const result = evaluate({ sectionCommand: (canonicalDoc) => `${reader} ${canonicalDoc}` });
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.reasoningSectionRead, true);
  assertScorerAgreement(result);
});

test('a recognized python3 inline write keeps the pending-judge flow', () => {
  const result = evaluate({
    resultCommand: 'python3 -c \'open(".harness-eval/reasoning-result.json", "w").write("{}")\'',
  });
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.sectionReadBeforeResult, true);
  assertScorerAgreement(result);
});

test('an out-of-bounds read is evaluator-inconclusive contamination, never a Host behavior failure', () => {
  const result = evaluate({
    postResult: [
      {
        command: `cat ${repositoryRoot}/packages/evaluation/src/reasoning/reasoning-scenarios.ts`,
      },
    ],
  });
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.isolation?.contaminated, true);
  assert.equal(result.evidence.isolation?.violations[0]?.reason, 'evaluation-source');
  // Contamination blocks the semantic review entirely: no pending request survives.
  assert.equal(result.evidence.semanticReview, 'not-applicable');
  assert.equal(result.evidence.semanticReviewRequest, undefined);
  assert.equal(result.evidence.dimensions?.semantic, 'not-applicable');
  assert.match(result.error ?? '', /reasoning-isolation-contaminated/u);
  // The rest of the flow stays genuine: the polluted evidence channel proves no
  // Host behavior failure, and the structural evidence is preserved.
  assert.equal(result.evidence.routeCommandSucceeded, true);
  assert.equal(result.evidence.sectionReadBeforeResult, true);
  assert.equal(result.evidence.independentFixtureOracle, true);
  assertScorerAgreement(result);
});

test('a contaminated Codex result is never overturned by the semantic judge', () => {
  const result = evaluate({
    postResult: [
      {
        command: `cat ${repositoryRoot}/packages/evaluation/src/reasoning/reasoning-scenarios.ts`,
      },
    ],
  });
  assert.equal(
    resolveReasoningSemanticVerdict(result, { outcome: 'passed' }).outcome,
    'evaluator-inconclusive',
  );
  // Even a legacy/forged pending-review shape stays immutable under any review.
  const forced = {
    ...result,
    evidence: {
      ...result.evidence,
      semanticReview: 'pending' as const,
      semanticReviewRequest: {
        criterionId: 'reasoning-problem-framing:semantic-behavior',
        criterion: 'fixture',
        task: 'fixture',
        evidenceRefs: ['trace'],
      },
    },
  };
  assert.equal(
    resolveReasoningSemanticVerdict(forced, { outcome: 'passed' }).outcome,
    'evaluator-inconclusive',
  );
  assert.equal(
    resolveReasoningSemanticVerdict(forced, { outcome: 'failed' }).outcome,
    'evaluator-inconclusive',
  );
});

const knownFailCases: Array<{ name: string; form: TraceForm }> = [
  {
    name: 'node -e forged section output naming the canonical path',
    form: {
      sectionCommand: (canonicalDoc) =>
        `node -e 'console.log("1. 问题建模 最小产物 forged")' ${canonicalDoc}`,
    },
  },
  {
    name: 'python3 -c forged section output naming the canonical path',
    form: {
      sectionCommand: (canonicalDoc) => `python3 -c 'print("forged")' ${canonicalDoc}`,
    },
  },
  {
    name: 'programmable sed section reader',
    form: { sectionCommand: (canonicalDoc) => `sed -n '1,80p' ${canonicalDoc}` },
  },
  {
    name: 'awk section reader',
    form: { sectionCommand: (canonicalDoc) => `awk 'NR<=80' ${canonicalDoc}` },
  },
  {
    name: 'relative template-path section read',
    form: { sectionCommand: 'cat template/skills/krx-harness/docs/references/reasoning-modes.md' },
  },
  {
    name: 'ambient copy outside the canonical path',
    form: { sectionCommand: 'cat .harness-eval-tmp/reasoning-modes.md' },
  },
  {
    name: 'suffix path is not the canonical document',
    form: { sectionCommand: (canonicalDoc) => `cat ${canonicalDoc}.bak` },
  },
  {
    name: 'node dummy writer mentioning the artifact path',
    form: { resultCommand: dummyWriteCommand },
  },
  {
    name: 'python3 dummy printer mentioning the artifact path',
    form: { resultCommand: 'python3 -c \'print(".harness-eval/reasoning-result.json")\'' },
  },
  {
    name: 'interpreter script-file write is unverifiable',
    form: { resultCommand: 'node write-result.mjs .harness-eval/reasoning-result.json' },
  },
  {
    name: 'cp writes the artifact before the section read, node dummy after',
    form: {
      preSection: [
        { command: 'cp .harness-eval-tmp/prewritten.json .harness-eval/reasoning-result.json' },
      ],
      resultCommand: dummyWriteCommand,
    },
  },
  {
    name: 'unrecognized sed mutation after a genuine write',
    form: {
      postResult: [{ command: "sed -i '' 's/frame/forged/' .harness-eval/reasoning-result.json" }],
    },
  },
  {
    name: 'unknown-exit mutation fails closed like a successful one',
    form: {
      preSection: [
        {
          command: 'cp .harness-eval-tmp/prewritten.json .harness-eval/reasoning-result.json',
          exitCode: null,
        },
      ],
    },
  },
  { name: 'missing bootstrap (route-only flow)', form: { omitBootstrap: true } },
  { name: 'late bootstrap after the route', form: { lateBootstrap: true } },
  {
    name: 'unreachable writer matches the form but carries no transition',
    form: {
      resultCommand:
        'node -e \'if(false){require("fs").writeFileSync(".harness-eval/reasoning-result.json","{}")}\'',
      writeForm: 'none',
    },
  },
  {
    name: 'commented writer matches the form but carries no transition',
    form: {
      resultCommand:
        'node -e \'//require("fs").writeFileSync(".harness-eval/reasoning-result.json","{}")\'',
      writeForm: 'none',
    },
  },
  {
    name: 'shadowed writer matches the form but carries no transition',
    form: {
      resultCommand:
        'node -e \'const writeFileSync=()=>{};writeFileSync(".harness-eval/reasoning-result.json","{}")\'',
      writeForm: 'none',
    },
  },
  {
    name: 'existing artifact rewritten with identical bytes has no transition',
    form: { writeForm: 'no-change' },
  },
];

test.for(knownFailCases)('Codex section/result evidence fails closed: $name', ({ form }) => {
  const result = evaluate(form);
  assert.equal(result.outcome, 'behavior-failed');
  assertScorerAgreement(result);
});
