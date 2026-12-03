/**
 * Producer→record→scorer ordered tool-write chain. The genuine collector
 * (`collectResultWriteObservation`) must bind the native/patch tool-write
 * attestation to the artifact states adjacent to the tool position, and the
 * shared judgment must chain inline records by trace index: initial → pre-tool
 * records → toolWrite.before, then toolWrite.after → post-tool records → final.
 * A legitimate read-only inline JSON verification after the tool write keeps the
 * write proven for both Host recomputes; out-of-order journals and unrecognized
 * mutations fail closed.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../__tests__/run-fixture.js';
import { recomputeCodexReasoningEvidence } from '../../adapters/codex/reasoning/reasoning-recompute.js';
import { codexReasoningCanonicalDocPath } from '../../adapters/codex/reasoning/reasoning-setup.js';
import { recomputeOpenCodeReasoningEvidence } from '../../adapters/opencode/reasoning/reasoning-recompute.js';
import { openCodeReasoningCanonicalDocPath } from '../../adapters/opencode/reasoning/reasoning-setup.js';
import { provenResultWriteIndex } from '../reasoning-result-write.mjs';
import { getReasoningScenario, reasoningSectionEvidence } from '../reasoning-scenarios.js';
import type { ReasoningCommandTrace } from '../reasoning-types.js';
import { collectResultWriteObservation } from '../reasoning-write-observation.js';
import {
  prepareResultWriteChannel,
  resultWriteSnapshot,
} from './result-write-observation-support.js';

const artifactRel = '.harness-eval/reasoning-result.json';
const finalBytes = '{"goal":"restore-sync-sla"}';
const verifyCommand = `node -e 'JSON.parse(require("fs").readFileSync("${artifactRel}","utf8"))'`;
const verifyEntry = { command: verifyCommand, exitCode: 0, output: '' };
const nativeWrite = {
  command: '',
  exitCode: null,
  output: '',
  native: { tool: 'write', target: artifactRel, outcome: 'completed' as const },
};
const patchCommand = [
  "apply_patch <<'EOF'",
  '*** Begin Patch',
  `*** Add File: ${artifactRel}`,
  `+${finalBytes}`,
  '*** End Patch',
  'EOF',
].join('\n');
const patchWrite = { command: patchCommand, exitCode: 0, output: '' };

const scenarioFor = {
  codex: 'reasoning-problem-framing',
  opencode: 'reasoning-evidence-update',
} as const;

function sectionOutput(mode: string): string {
  const evidence = reasoningSectionEvidence[mode];
  assert.ok(evidence);
  return [
    '# Reasoning Modes',
    `## ${evidence.heading}`,
    `${evidence.marker}：goal。`,
    'x'.repeat(300),
  ].join('\n');
}

/** A genuine trace up to (and including) the section read, bound to the repo. */
function leadTrace(host: 'codex' | 'opencode', repo: string): ReasoningCommandTrace {
  const scenario = getReasoningScenario(scenarioFor[host]);
  const canonicalDoc =
    host === 'codex'
      ? codexReasoningCanonicalDocPath(repo)
      : openCodeReasoningCanonicalDocPath(repo);
  return [
    {
      command: `krx bootstrap --project ${repo} --detail brief --json '${scenario.prompt}'`,
      exitCode: 0,
      output: '{}',
    },
    {
      command: `krx route --json '${scenario.prompt}'`,
      exitCode: 0,
      output: JSON.stringify({
        reasoningModes: [{ mode: scenario.mode, activation: scenario.activation }],
        rawQuery: [scenario.prompt],
      }),
    },
    { command: `cat ${canonicalDoc}`, exitCode: 0, output: sectionOutput(scenario.mode) },
  ];
}

function recompute(host: 'codex' | 'opencode', trace: ReasoningCommandTrace, envelope: unknown) {
  const scenario = getReasoningScenario(scenarioFor[host]);
  return host === 'codex'
    ? recomputeCodexReasoningEvidence(trace, scenario, envelope as never)
    : recomputeOpenCodeReasoningEvidence(trace, scenario, envelope as never);
}

for (const host of ['codex', 'opencode'] as const) {
  const toolWrite = host === 'codex' ? patchWrite : nativeWrite;

  test(`${host}: a read-only inline verification after the tool write is a producer→record→scorer known-pass`, () => {
    const root = temporaryDirectory();
    const repo = join(root, 'repo');
    const trace = [...leadTrace(host, repo), toolWrite, verifyEntry];
    const toolIndex = 3;
    const channel = prepareResultWriteChannel(root, trace, {
      finalBytes,
      toolWriteIndex: toolIndex,
    });
    const envelope = collectResultWriteObservation(channel, trace);
    // The attestation binds the tool position to the adjacent artifact states.
    assert.ok(envelope.toolWrite);
    assert.equal(envelope.toolWrite.index, toolIndex);
    assert.deepEqual(envelope.toolWrite.before, resultWriteSnapshot(null));
    assert.deepEqual(envelope.toolWrite.after, resultWriteSnapshot(finalBytes));
    // The post-write verification record chains from the attested after-state.
    assert.equal(envelope.records?.length, 1);
    assert.deepEqual(envelope.records?.[0]?.before, resultWriteSnapshot(finalBytes));
    assert.equal(provenResultWriteIndex(trace, envelope), toolIndex);
    const recomputed = recompute(host, trace, envelope);
    assert.equal(recomputed.resultWriteProven, true);
    assert.equal(recomputed.sectionReadBeforeResult, true);
  });

  test(`${host}: read-only verifications on both sides of the tool write stay a known-pass`, () => {
    const root = temporaryDirectory();
    const repo = join(root, 'repo');
    const trace = [...leadTrace(host, repo), verifyEntry, toolWrite, verifyEntry];
    const toolIndex = 4;
    const channel = prepareResultWriteChannel(root, trace, {
      finalBytes,
      toolWriteIndex: toolIndex,
    });
    const envelope = collectResultWriteObservation(channel, trace);
    assert.ok(envelope.toolWrite);
    assert.deepEqual(envelope.toolWrite.before, resultWriteSnapshot(null));
    assert.deepEqual(envelope.toolWrite.after, resultWriteSnapshot(finalBytes));
    assert.equal(envelope.records?.length, 2);
    assert.equal(provenResultWriteIndex(trace, envelope), toolIndex);
    const recomputed = recompute(host, trace, envelope);
    assert.equal(recomputed.resultWriteProven, true);
    assert.equal(recomputed.sectionReadBeforeResult, true);
  });

  test(`${host}: an out-of-order post-write journal record fails closed`, () => {
    const root = temporaryDirectory();
    const repo = join(root, 'repo');
    const trace = [...leadTrace(host, repo), toolWrite, verifyEntry];
    const channel = prepareResultWriteChannel(root, trace, { finalBytes, toolWriteIndex: 3 });
    const envelope = collectResultWriteObservation(channel, trace);
    // Forge the post-write record to claim the pre-write (absent) state.
    assert.ok(envelope.records?.[0]);
    envelope.records[0].before = resultWriteSnapshot(null);
    assert.equal(provenResultWriteIndex(trace, envelope), -1);
    assert.equal(recompute(host, trace, envelope).resultWriteProven, false);
  });

  test(`${host}: an unrecognized mutation after the tool write fails closed`, () => {
    const root = temporaryDirectory();
    const repo = join(root, 'repo');
    const trace = [
      ...leadTrace(host, repo),
      toolWrite,
      verifyEntry,
      { command: `cp prewritten.json ${artifactRel}`, exitCode: 0, output: '' },
    ];
    const channel = prepareResultWriteChannel(root, trace, { finalBytes, toolWriteIndex: 3 });
    const envelope = collectResultWriteObservation(channel, trace);
    assert.equal(provenResultWriteIndex(trace, envelope), -1);
    assert.equal(recompute(host, trace, envelope).resultWriteProven, false);
  });
}
