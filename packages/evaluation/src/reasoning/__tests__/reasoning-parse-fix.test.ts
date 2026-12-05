/**
 * Reasoning eval parse fixes (opencode-full-final-20261202-205658 evidence +
 * opencode-optimize-20261203-060710 baseline). Three confirmed parser defects:
 *
 * D1: a strict single-line inline-eval probe piped through head/tail
 *     (`python3 -c "…" 2>&1 | head -3`) is journaled by the fixture wrapper
 *     (the shell strips the redirect and splits the pipeline before exec), but
 *     the whole-command observation predicate returns null, so the persisted
 *     record cannot align and a genuine native write turns evaluator-inconclusive.
 *     The strict invocations must be expanded per splitSegments and aligned to the
 *     journal records in order, identically for producer and scorer.
 *
 * D2: `jq` is a non-mutating reader in the structural whitelist but is absent from
 *     the read-only verification whitelist, so a compound `jq … >/dev/null && jq …`
 *     or `git status; git diff --check; jq …` cannot be proven read-only and is
 *     misclassified as an unknown artifact mutation (evaluator-inconclusive).
 *
 * D3: a heredoc whose closing terminator is followed by a newline and another
 *     command (`python3 - <<'PY' … PY\ngit status --porcelain=v1`) is not split:
 *     the trailing `git status` glues onto the heredoc segment, the heredoc script
 *     no longer extracts, and a genuine read-only verification is misclassified as
 *     a known artifact mutation (behavior-failed).
 *
 * Whole-command mutation scanning, forged/tee/redirect negatives and the
 * producer→record→scorer same-byte chain are preserved.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../__tests__/run-fixture.js';
import { recomputeCodexReasoningEvidence } from '../../adapters/codex/reasoning/reasoning-recompute.js';
import { recomputeOpenCodeReasoningEvidence } from '../../adapters/opencode/reasoning/reasoning-recompute.js';
import { splitSegments } from '../reasoning-readonly-command-shape.mjs';
import { isProvableReadOnlyVerification } from '../reasoning-readonly-verification.mjs';
import { isKnownResultMutation } from '../reasoning-result-mutation-class.mjs';
import {
  hasUnknownResultMutation,
  isUnknownResultMutation,
  isUnrecognizedResultMutation,
  provenResultWriteIndex,
  reasoningResultWriteUncertain,
} from '../reasoning-result-write.mjs';
import { getReasoningScenario } from '../reasoning-scenarios.js';
import type { ReasoningCommandTrace } from '../reasoning-types.js';
import {
  collectResultWriteObservation,
  createResultWriteObservationChannel,
  type ResultWriteObservationChannel,
} from '../reasoning-write-observation.js';
import { resultWriteSnapshot } from './result-write-observation-support.js';

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const artifactRel = '.harness-eval/reasoning-result.json';
const finalBytes = '{"goal":"restore-sync-sla"}';
const fixtureRoot = '/tmp/kyrbis-parse-fix';
const repo = join(fixtureRoot, 'repo');
const schemaAbs = join(
  fixtureRoot,
  'candidate/template/skills/krx-harness/assets/schemas/reasoning-result-evidence-update.schema.json',
);

const nativeWrite: ReasoningCommandTrace[number] = {
  command: '',
  exitCode: null,
  output: '',
  native: { tool: 'write', target: artifactRel, outcome: 'completed' },
};

/** Create a real observation channel with the repo/shim directories prepared. */
function makeChannel(root: string): ResultWriteObservationChannel {
  mkdirSync(join(root, 'repo', '.harness-eval'), { recursive: true });
  mkdirSync(join(root, 'shim'), { recursive: true });
  return createResultWriteObservationChannel({
    root,
    repo: join(root, 'repo'),
    shimDir: join(root, 'shim'),
  });
}

// --- D3: heredoc terminator newline must start a new segment ------------------

/** Real `cd <repo> && python3 - <<'PY' … PY\ngit status --porcelain=v1` (evidence-update-explicit idx19). */
const heredocThenGitStatus = `cd ${repo} && python3 - <<'PY'
import json,sys
p='${artifactRel}'
d=json.load(open(p))
s=json.load(open('${schemaAbs}'))
try:
    import jsonschema
    jsonschema.validate(d,s); print('jsonschema: valid')
except ImportError:
    req=s['required']
    assert all(k in d for k in req), [k for k in req if k not in d]
    print('manual-schema: valid (jsonschema not installed)')
PY
git status --porcelain=v1`;

test('D3 splitSegments separates the command after a heredoc terminator newline', () => {
  const segments = splitSegments(heredocThenGitStatus);
  assert.ok(segments);
  assert.equal(segments?.length, 3);
  assert.equal(segments?.[0], `cd ${repo}`);
  assert.ok(segments?.[1]?.startsWith("python3 - <<'PY'"));
  assert.ok(segments?.[1]?.endsWith('PY'));
  assert.equal(segments?.[2], 'git status --porcelain=v1');
});

test('D3 a heredoc verification followed by git status is provably read-only, not a mutation', () => {
  assert.equal(isProvableReadOnlyVerification(heredocThenGitStatus), true);
  assert.equal(isUnrecognizedResultMutation(heredocThenGitStatus), false);
  assert.equal(isUnknownResultMutation(heredocThenGitStatus), false);
});

test('D3 a heredoc verification followed by git status keeps the native write proven', () => {
  // The heredoc body is fed via stdin (`python3 -`), so the wrapper journals no
  // record for it; the empty journal must still align and the write must survive.
  const trace: ReasoningCommandTrace = [
    nativeWrite,
    { command: heredocThenGitStatus, exitCode: 0, output: 'jsonschema: valid\n' },
  ];
  const envelope = collectWithRecords(trace, []);
  assert.equal(provenResultWriteIndex(trace, envelope), 0);
  assert.equal(reasoningResultWriteUncertain(trace, envelope), false);
  assert.equal(hasUnknownResultMutation(trace), false);
});

test('D3 a heredoc with a write-mode body followed by git status stays a known mutation', () => {
  const command = `python3 - <<'PY'
open('${artifactRel}','w').write("{}")
PY
git status --porcelain=v1`;
  assert.equal(isProvableReadOnlyVerification(command), false);
  assert.equal(isUnrecognizedResultMutation(command), true);
  assert.equal(isKnownResultMutation(command), true);
});

test('D3 a heredoc terminator at EOF (no trailing newline) still extracts as one segment', () => {
  const command = `python3 - <<'PY'
import json
d=json.load(open('${artifactRel}'))
print(len(d))
PY`;
  const segments = splitSegments(command);
  assert.equal(segments?.length, 1);
  assert.equal(isProvableReadOnlyVerification(command), true);
});

// --- D2: jq must be a provable read-only reader (whitelist alignment) ---------

/** Real `jq -e . artifact >/dev/null && jq -r 'keys[]' artifact` (pre-execution-judgment-explicit idx15). */
const jqCompound = `jq -e . ${artifactRel} >/dev/null && jq -r 'keys[]' ${artifactRel}`;
/** Real `git status --short; git diff --check; jq . artifact` (current pre-execution-judgment idx14). */
const gitJqCompound = `git status --short; git diff --check; jq . ${artifactRel}`;

test.for([
  { name: 'jq -e >/dev/null && jq -r keys', command: jqCompound },
  { name: 'git status; git diff --check; jq', command: gitJqCompound },
])('D2 a jq read-only verification is not an unknown mutation: $name', ({ command }) => {
  assert.equal(isProvableReadOnlyVerification(command), true);
  assert.equal(isUnrecognizedResultMutation(command), false);
  assert.equal(isUnknownResultMutation(command), false);
});

test('D2 jq output redirect to a real file is still not read-only', () => {
  assert.equal(isProvableReadOnlyVerification(`jq . ${artifactRel} > /tmp/out.json`), false);
  assert.equal(isProvableReadOnlyVerification(`jq . ${artifactRel} > ${artifactRel}`), false);
});

// --- D1: piped strict inline-eval probes must align to journal records --------

/** Real `python3 -c "import jsonschema, sys; print(jsonschema.__version__)" 2>&1 | head -3`. */
const probeHeadScript = 'import jsonschema, sys; print(jsonschema.__version__)';
const probeHead = `python3 -c "${probeHeadScript}" 2>&1 | head -3`;
/** Real single-line schema validation piped through tail (system-structure-explicit idx17). */
const probeTailScript = `import jsonschema, json; s=json.load(open('${schemaAbs}')); d=json.load(open('${artifactRel}')); jsonschema.validate(d,s); print('schema-validation: ok')`;
const probeTail = `python3 -c "${probeTailScript}" 2>&1 | tail -3`;

/** Journal the given records into a real channel and collect the producer envelope. */
function collectWithRecords(
  trace: ReasoningCommandTrace,
  records: Array<{
    interpreter: string;
    script: string;
    exitCode: number | null;
    before: ReturnType<typeof resultWriteSnapshot>;
    after: ReturnType<typeof resultWriteSnapshot>;
  }>,
): ReturnType<typeof collectResultWriteObservation> {
  const root = temporaryDirectory();
  const channel = makeChannel(root);
  const lines = records.map((record, index) =>
    JSON.stringify({
      seq: index + 1,
      interpreter: record.interpreter,
      scriptSha256: sha256(record.script),
      exitCode: record.exitCode,
      before: record.before,
      after: record.after,
    }),
  );
  writeFileSync(channel.journalPath, lines.length ? `${lines.join('\n')}\n` : '');
  writeFileSync(join(root, 'repo', artifactRel), finalBytes);
  return collectResultWriteObservation(channel, trace);
}

test.for([
  { name: 'python3 -c probe 2>&1 | head -3', command: probeHead, script: probeHeadScript },
  { name: 'python3 -c schema probe 2>&1 | tail -3', command: probeTail, script: probeTailScript },
])(
  'D1 a journaled piped probe aligns and keeps the native write proven: $name',
  ({ command, script }) => {
    const trace: ReasoningCommandTrace = [nativeWrite, { command, exitCode: 0, output: 'ok\n' }];
    const final = resultWriteSnapshot(finalBytes);
    const envelope = collectWithRecords(trace, [
      { interpreter: 'python3', script, exitCode: 0, before: final, after: final },
    ]);
    assert.equal(provenResultWriteIndex(trace, envelope), 0);
    assert.equal(reasoningResultWriteUncertain(trace, envelope), false);
    assert.equal(hasUnknownResultMutation(trace), false);
    const scenario = getReasoningScenario('reasoning-evidence-update-explicit');
    const oc = recomputeOpenCodeReasoningEvidence(trace, scenario, envelope);
    const cx = recomputeCodexReasoningEvidence(trace, scenario, envelope);
    assert.equal(oc.resultWriteProven, true);
    assert.equal(cx.resultWriteProven, true);
    assert.equal(oc.resultWriteUncertain, false);
    assert.equal(cx.resultWriteUncertain, false);
  },
);

test('D1 a compound with two strict inline-eval segments aligns both records in order', () => {
  const command = `node -e 'console.log(1)' && python3 -c "print(2)"`;
  const trace: ReasoningCommandTrace = [nativeWrite, { command, exitCode: 0, output: '1\n2\n' }];
  const final = resultWriteSnapshot(finalBytes);
  const envelope = collectWithRecords(trace, [
    { interpreter: 'node', script: 'console.log(1)', exitCode: 0, before: final, after: final },
    { interpreter: 'python3', script: 'print(2)', exitCode: 0, before: final, after: final },
  ]);
  assert.equal(provenResultWriteIndex(trace, envelope), 0);
  assert.equal(reasoningResultWriteUncertain(trace, envelope), false);
});

test('D1 a forged script digest for a piped probe still fails closed', () => {
  const trace: ReasoningCommandTrace = [
    nativeWrite,
    { command: probeHead, exitCode: 0, output: 'ok\n' },
  ];
  const final = resultWriteSnapshot(finalBytes);
  const root = temporaryDirectory();
  const channel = makeChannel(root);
  writeFileSync(
    channel.journalPath,
    `${JSON.stringify({
      seq: 1,
      interpreter: 'python3',
      scriptSha256: 'c'.repeat(64),
      exitCode: 0,
      before: final,
      after: final,
    })}\n`,
  );
  writeFileSync(join(root, 'repo', artifactRel), finalBytes);
  const envelope = collectResultWriteObservation(channel, trace);
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('D1 a missing record for a piped probe (bypassed wrapper) still fails closed', () => {
  const trace: ReasoningCommandTrace = [
    nativeWrite,
    { command: probeHead, exitCode: 0, output: 'ok\n' },
  ];
  const envelope = collectWithRecords(trace, []);
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('D1 a tee mutation piped after a probe still invalidates the write', () => {
  const teeCommand = `python3 -c "${probeHeadScript}" 2>&1 | tee ${artifactRel}`;
  const trace: ReasoningCommandTrace = [
    nativeWrite,
    { command: teeCommand, exitCode: 0, output: '' },
  ];
  const final = resultWriteSnapshot(finalBytes);
  const envelope = collectWithRecords(trace, [
    { interpreter: 'python3', script: probeHeadScript, exitCode: 0, before: final, after: final },
  ]);
  assert.equal(isUnrecognizedResultMutation(teeCommand), true);
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});
