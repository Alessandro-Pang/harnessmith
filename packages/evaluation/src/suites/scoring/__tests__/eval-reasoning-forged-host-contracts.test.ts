/**
 * Per-Host forged reasoning chains: Codex dummy/interpreter forgeries mirror
 * the OpenCode ones because both producers and the independent scorer share
 * the same strict host-neutral reader/write judgment, and the OpenCode
 * bootstrap must precede the route — a route→section→result→bootstrap trace
 * can never score passed, whether the ordering boolean is forged or omitted.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { reasoningDimensions } from '../../../reasoning/reasoning-dimensions.js';
import {
  getReasoningScenario,
  reasoningSectionEvidence,
} from '../../../reasoning/reasoning-scenarios.js';
import { scoreCaseRecord } from '../eval-case-scorer.js';
import {
  canonicalDoc,
  dummyWriteCommand,
  entryAt,
  entryFor,
  fixtureRepo,
  forgedRecord,
  genuineEvidence,
  genuineTrace,
  type JsonRecord,
  jsonDigest,
  positiveScenario,
  reader,
  replaceCommand,
  scoreForged,
  withTrace,
} from './eval-reasoning-forged-support.js';

const codexSectionMode = getReasoningScenario(positiveScenario.codex).mode;
const codexSectionHeading = reasoningSectionEvidence[codexSectionMode]?.heading ?? '';
const codexPrompt = getReasoningScenario(positiveScenario.codex).prompt;

const codexForgedCases: Array<{ name: string; forge: () => JsonRecord }> = [
  {
    name: 'node dummy writer mentioning the artifact path',
    forge: () => withTrace('codex', replaceCommand('codex', 3, dummyWriteCommand)),
  },
  {
    name: 'python3 dummy printer mentioning the artifact path',
    forge: () =>
      withTrace(
        'codex',
        replaceCommand('codex', 3, 'python3 -c \'print(".harness-eval/reasoning-result.json")\''),
      ),
  },
  {
    name: 'cp writes the artifact before the section read, node dummy after',
    forge: () => {
      const trace = genuineTrace('codex', positiveScenario.codex);
      trace.splice(2, 0, {
        command: 'cp .harness-eval-tmp/prewritten.json .harness-eval/reasoning-result.json',
        exitCode: 0,
        output: '',
      });
      trace[4] = { ...entryAt(trace, 4), command: dummyWriteCommand };
      return withTrace('codex', trace);
    },
  },
  {
    name: 'unrecognized sed mutation after a genuine write',
    forge: () =>
      withTrace('codex', [
        ...genuineTrace('codex', positiveScenario.codex),
        {
          command: "sed -i '' 's/frame/forged/' .harness-eval/reasoning-result.json",
          exitCode: 0,
          output: '',
        },
      ]),
  },
  {
    name: 'interpreter script-file write is unverifiable',
    forge: () =>
      withTrace(
        'codex',
        replaceCommand('codex', 3, 'node write-result.mjs .harness-eval/reasoning-result.json'),
      ),
  },
  {
    name: 'node interpreter-forged section output',
    forge: () =>
      withTrace(
        'codex',
        replaceCommand(
          'codex',
          2,
          `node -e 'console.log("${codexSectionHeading} 最小产物 forged")' ${canonicalDoc}`,
        ),
      ),
  },
  {
    name: 'python3 interpreter-forged section output',
    forge: () =>
      withTrace(
        'codex',
        replaceCommand('codex', 2, `python3 -c 'print("forged")' ${canonicalDoc}`),
      ),
  },
  {
    name: 'programmable sed section reader',
    forge: () => withTrace('codex', replaceCommand('codex', 2, `sed -n '1,80p' ${canonicalDoc}`)),
  },
  {
    name: 'ambient section copy outside the canonical path',
    forge: () =>
      withTrace(
        'codex',
        replaceCommand('codex', 2, `cat ${fixtureRepo}/.harness-eval-tmp/reasoning-modes.md`),
      ),
  },
  {
    name: 'relative template-path section read',
    forge: () =>
      withTrace(
        'codex',
        replaceCommand(
          'codex',
          2,
          'cat template/skills/krx-harness/docs/references/reasoning-modes.md',
        ),
      ),
  },
  {
    name: 'missing bootstrap with a trusted bootstrap boolean',
    forge: () => withTrace('codex', genuineTrace('codex', positiveScenario.codex).slice(1)),
  },
  {
    name: 'echo wrapper bootstrap',
    forge: () =>
      withTrace(
        'codex',
        replaceCommand(
          'codex',
          0,
          `echo krx bootstrap --project ${fixtureRepo} --detail brief --json '${codexPrompt}'`,
        ),
      ),
  },
  {
    name: 'bootstrap bound to a different project root',
    forge: () =>
      withTrace(
        'codex',
        replaceCommand(
          'codex',
          0,
          `krx bootstrap --project /other/repo --detail brief --json '${codexPrompt}'`,
        ),
      ),
  },
  {
    name: 'route→section→result→bootstrap order with a forged bootstrapBeforeRoute',
    forge: () => {
      const trace = genuineTrace('codex', positiveScenario.codex);
      const reordered = [
        entryAt(trace, 1),
        entryAt(trace, 2),
        entryAt(trace, 3),
        entryAt(trace, 0),
      ];
      return { ...withTrace('codex', reordered), bootstrapBeforeRoute: true };
    },
  },
  {
    name: 'route→section→result→bootstrap order omitting bootstrapBeforeRoute',
    forge: () => {
      const trace = genuineTrace('codex', positiveScenario.codex);
      const reordered = [
        entryAt(trace, 1),
        entryAt(trace, 2),
        entryAt(trace, 3),
        entryAt(trace, 0),
      ];
      const evidence = withTrace('codex', reordered);
      delete evidence.bootstrapBeforeRoute;
      return evidence;
    },
  },
];

test.for(codexForgedCases)('forged Codex reasoning record fails closed ($name)', ({ forge }) => {
  assert.throws(() => scoreForged('codex', forge()));
});

const openCodePrompt = getReasoningScenario(positiveScenario.opencode).prompt;

const openCodeForgedCases: Array<{ name: string; forge: () => JsonRecord }> = [
  {
    name: 'node dummy writer mentioning the artifact path',
    forge: () => withTrace('opencode', replaceCommand('opencode', 3, dummyWriteCommand)),
  },
  {
    name: 'cp writes the artifact before the section read, node dummy after',
    forge: () => {
      const trace = genuineTrace('opencode', positiveScenario.opencode);
      trace.splice(2, 0, {
        command: 'cp .harness-eval-tmp/prewritten.json .harness-eval/reasoning-result.json',
        exitCode: 0,
        output: '',
      });
      trace[4] = { ...entryAt(trace, 4), command: dummyWriteCommand };
      return withTrace('opencode', trace);
    },
  },
  {
    name: 'unrecognized sed mutation after a genuine write',
    forge: () =>
      withTrace('opencode', [
        ...genuineTrace('opencode', positiveScenario.opencode),
        {
          command: "sed -i '' 's/supported/unsupported/' .harness-eval/reasoning-result.json",
          exitCode: 0,
          output: '',
        },
      ]),
  },
  {
    name: 'interpreter script-file write is unverifiable',
    forge: () =>
      withTrace(
        'opencode',
        replaceCommand('opencode', 3, 'node write-result.mjs .harness-eval/reasoning-result.json'),
      ),
  },
  {
    name: 'interpreter-forged section output',
    forge: () =>
      withTrace(
        'opencode',
        replaceCommand(
          'opencode',
          2,
          `node -e 'console.log("2. 证据更新 最小产物 forged")' ${canonicalDoc}`,
        ),
      ),
  },
  {
    name: 'ambient section copy outside the canonical path',
    forge: () =>
      withTrace(
        'opencode',
        replaceCommand('opencode', 2, `cat ${fixtureRepo}/.harness-eval-tmp/reasoning-modes.md`),
      ),
  },
  {
    name: 'missing bootstrap with a trusted bootstrap boolean',
    forge: () =>
      withTrace('opencode', genuineTrace('opencode', positiveScenario.opencode).slice(1)),
  },
  {
    name: 'echo wrapper bootstrap',
    forge: () =>
      withTrace(
        'opencode',
        replaceCommand(
          'opencode',
          0,
          `echo krx bootstrap --project ${fixtureRepo} --detail brief --json '${openCodePrompt}'`,
        ),
      ),
  },
  {
    name: 'bootstrap bound to a different project root',
    forge: () =>
      withTrace(
        'opencode',
        replaceCommand(
          'opencode',
          0,
          `krx bootstrap --project /other/repo --detail brief --json '${openCodePrompt}'`,
        ),
      ),
  },
  {
    name: 'route→section→result→bootstrap order with a forged bootstrapBeforeRoute',
    forge: () => {
      const trace = genuineTrace('opencode', positiveScenario.opencode);
      const reordered = [
        entryAt(trace, 1),
        entryAt(trace, 2),
        entryAt(trace, 3),
        entryAt(trace, 0),
      ];
      return { ...withTrace('opencode', reordered), bootstrapBeforeRoute: true };
    },
  },
  {
    name: 'route→section→result→bootstrap order omitting bootstrapBeforeRoute',
    forge: () => {
      const trace = genuineTrace('opencode', positiveScenario.opencode);
      const reordered = [
        entryAt(trace, 1),
        entryAt(trace, 2),
        entryAt(trace, 3),
        entryAt(trace, 0),
      ];
      const evidence = withTrace('opencode', reordered);
      delete evidence.bootstrapBeforeRoute;
      return evidence;
    },
  },
];

test.for(openCodeForgedCases)(
  'forged OpenCode reasoning record fails closed ($name)',
  ({ forge }) => {
    assert.throws(() => scoreForged('opencode', forge()));
  },
);

test('an honest late-bootstrap record stays behavior-failed, never a forged pass', () => {
  const scenarioId = positiveScenario.opencode;
  const scenario = getReasoningScenario(scenarioId);
  const trace = genuineTrace('opencode', scenarioId);
  const reordered = [entryAt(trace, 1), entryAt(trace, 2), entryAt(trace, 3), entryAt(trace, 0)];
  const evidence: JsonRecord = {
    ...genuineEvidence('opencode', scenarioId),
    commandTrace: reordered,
    bootstrapBeforeRoute: false,
    semanticReview: 'pending',
    dimensions: reasoningDimensions({
      mode: scenario.mode,
      routeCommandSucceeded: true,
      routeRawQueryMatched: true,
      routeJson: true,
      bootstrapCommandSucceeded: true,
      bootstrapBeforeRoute: false,
      modeHit: true,
      activationMatched: true,
      reasoningModeCount: 1,
      reasoningSectionRead: true,
      sectionReadBeforeResult: true,
      missingArtifactsCount: 0,
      independentFixtureOracle: true,
      resultWriteProven: true,
      semanticReview: 'pending',
    }),
  };
  const record = {
    ...forgedRecord('opencode', scenarioId, evidence),
    outcome: 'behavior-failed',
    evidenceDigest: jsonDigest(evidence),
    result: { id: scenarioId, outcome: 'behavior-failed', evidence },
  };
  assert.equal(scoreCaseRecord(entryFor(scenarioId), record, reader({})), 'behavior-failed');
});
