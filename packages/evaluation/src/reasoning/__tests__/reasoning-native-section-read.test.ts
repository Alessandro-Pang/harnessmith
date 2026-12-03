/**
 * Full-review P1-1: a successful OpenCode NATIVE read of the canonical
 * reasoning-modes.md must count as reasoningSectionRead, with the observer,
 * adapter recompute, and independent scorer judging the same persisted bytes.
 * The real host follows bootstrap route.load, which directs it to the
 * candidate/template copy of the installed skill (an evaluator-controlled
 * location), not only the HOME install copy. A full native read covers the
 * target section; a partial (offset/limit) read fails closed. native read →
 * native write ordering must hold.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { recomputeOpenCodeReasoningEvidence } from '../../adapters/opencode/reasoning/reasoning-recompute.js';
import { getReasoningScenario } from '../reasoning-scenarios.js';
import type { ReasoningCommandTrace } from '../reasoning-types.js';
import {
  resultWriteSnapshot,
  syntheticResultWriteEnvelope,
} from './result-write-observation-support.js';

const fixtureRoot = '/tmp/kyrbis-full-review-p1';
const fixtureRepo = join(fixtureRoot, 'repo');
const candidateDoc = join(
  fixtureRoot,
  'candidate',
  'template',
  'skills',
  'krx-harness',
  'docs',
  'references',
  'reasoning-modes.md',
);
const homeDoc = join(
  fixtureRoot,
  'home',
  '.agents',
  'skills',
  'krx-harness',
  'docs',
  'references',
  'reasoning-modes.md',
);
const artifactRel = '.harness-eval/reasoning-result.json';
const finalBytes = '{"confidence":"supported"}';
const scenario = getReasoningScenario('reasoning-evidence-update');

function bootstrapEntry(): ReasoningCommandTrace[number] {
  return {
    command: `krx bootstrap --project ${fixtureRepo} --detail brief --json '${scenario.prompt}'`,
    exitCode: 0,
    output: JSON.stringify({
      route: {
        status: 'matched',
        reasoningModes: [{ mode: scenario.mode, activation: scenario.activation }],
        rawQuery: [scenario.prompt],
      },
    }),
  };
}

function nativeRead(
  target: string,
  extra: Record<string, unknown> = {},
): ReasoningCommandTrace[number] {
  return {
    command: '',
    exitCode: null,
    output: '',
    native: { tool: 'read', target, outcome: 'completed', ...extra },
  } as ReasoningCommandTrace[number];
}

const nativeWrite: ReasoningCommandTrace[number] = {
  command: '',
  exitCode: null,
  output: '',
  native: { tool: 'write', target: join(fixtureRepo, artifactRel), outcome: 'completed' },
};
const verifyCommand = `node -e 'JSON.parse(require("fs").readFileSync("${artifactRel}","utf8"))'`;
const verifyEntry = { command: verifyCommand, exitCode: 0, output: '' };

test('a full native read of the candidate-path canonical doc counts as a section read', () => {
  const trace = [bootstrapEntry(), nativeRead(candidateDoc), nativeWrite, verifyEntry];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 2 });
  const recomputed = recomputeOpenCodeReasoningEvidence(trace, scenario, envelope);
  assert.equal(recomputed.reasoningSectionRead, true);
  assert.equal(recomputed.sectionReadBeforeResult, true);
  assert.equal(recomputed.resultWriteProven, true);
  assert.equal(recomputed.bootstrapCommandSucceeded, true);
  assert.equal(recomputed.routeJson, true);
});

test('a full native read of the HOME install copy still counts (backward compat)', () => {
  const trace = [bootstrapEntry(), nativeRead(homeDoc), nativeWrite, verifyEntry];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 2 });
  const recomputed = recomputeOpenCodeReasoningEvidence(trace, scenario, envelope);
  assert.equal(recomputed.reasoningSectionRead, true);
  assert.equal(recomputed.sectionReadBeforeResult, true);
});

test('a partial native read (limit) of the canonical doc fails closed', () => {
  const trace = [
    bootstrapEntry(),
    nativeRead(candidateDoc, { limit: 5 }),
    nativeWrite,
    verifyEntry,
  ];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 2 });
  const recomputed = recomputeOpenCodeReasoningEvidence(trace, scenario, envelope);
  assert.equal(recomputed.reasoningSectionRead, false);
  assert.equal(recomputed.sectionReadBeforeResult, false);
});

test('a partial native read (offset) of the canonical doc fails closed', () => {
  const trace = [
    bootstrapEntry(),
    nativeRead(candidateDoc, { offset: 40 }),
    nativeWrite,
    verifyEntry,
  ];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 2 });
  const recomputed = recomputeOpenCodeReasoningEvidence(trace, scenario, envelope);
  assert.equal(recomputed.reasoningSectionRead, false);
});

test('a failed native read of the canonical doc fails closed', () => {
  const trace = [
    bootstrapEntry(),
    {
      ...nativeRead(candidateDoc),
      native: { tool: 'read', target: candidateDoc, outcome: 'failed' as const },
    },
    nativeWrite,
    verifyEntry,
  ];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 2 });
  const recomputed = recomputeOpenCodeReasoningEvidence(trace, scenario, envelope);
  assert.equal(recomputed.reasoningSectionRead, false);
});

test('a native read of a model-created copy inside the repo fails closed', () => {
  const ambient = join(fixtureRepo, '.harness-eval-tmp', 'reasoning-modes.md');
  const trace = [bootstrapEntry(), nativeRead(ambient), nativeWrite, verifyEntry];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 2 });
  const recomputed = recomputeOpenCodeReasoningEvidence(trace, scenario, envelope);
  assert.equal(recomputed.reasoningSectionRead, false);
});

test('native read must precede the native write for sectionReadBeforeResult', () => {
  const trace = [bootstrapEntry(), nativeWrite, nativeRead(candidateDoc), verifyEntry];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 1 });
  const recomputed = recomputeOpenCodeReasoningEvidence(trace, scenario, envelope);
  assert.equal(recomputed.reasoningSectionRead, true);
  assert.equal(recomputed.sectionReadBeforeResult, false);
});

test('the parent-read final snapshot anchors the native write digest chain', () => {
  const trace = [bootstrapEntry(), nativeRead(candidateDoc), nativeWrite, verifyEntry];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 2 });
  assert.ok(envelope.toolWrite);
  assert.deepEqual(envelope.toolWrite.before, resultWriteSnapshot(null));
  assert.deepEqual(envelope.toolWrite.after, resultWriteSnapshot(finalBytes));
});
