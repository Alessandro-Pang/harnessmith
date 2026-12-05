/**
 * Latest real full-run (opencode-full-final-20261202-213336) Reasoning P1 shapes.
 *
 * P1-1: five activated cases failed because (a) genuine post-write verifications
 * were misclassified as known artifact mutations, (b) the wrapper journals a
 * safe-redirect-stripped strict inline-eval invocation that the persisted trace
 * keeps with its redirect (alignment break), and (c) consecutive native
 * write→edit attestations were anchored to the parent-read initial state instead
 * of chaining edit.before = write.after when no journal record sits between them.
 * A chain that cannot close must be evaluator-inconclusive, never behavior-failed.
 *
 * P1-2: a targeted `grep -n "<fixed heading>" -A <bounded> <canonicalDoc>` whose
 * output carries the heading + marker is a genuine section read (closed-loop
 * explicit known-pass), strictly limited to the canonical path, the exact heading
 * and a finite window.
 *
 * P1-3: the no-mode negative may verify with an ordered write-then-verify compound
 * `printf '<bytes>' > <file> && od -c <file> && test "$(cat <file>)" = "ready" &&
 * echo VERIFY`; the post-write verification segments plus the parent-read ready
 * bytes prove it. Forged / unverified shapes stay known-fail.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../__tests__/run-fixture.js';
import { recomputeCodexReasoningEvidence } from '../../adapters/codex/reasoning/reasoning-recompute.js';
import { recomputeOpenCodeReasoningEvidence } from '../../adapters/opencode/reasoning/reasoning-recompute.js';
import {
  entryFor,
  forgedRecord,
  reader,
  reviewArtifact,
  routeReport,
} from '../../suites/scoring/__tests__/eval-reasoning-forged-support.js';
import { scoreCaseRecord } from '../../suites/scoring/eval-case-scorer.js';
import { repositoryRoot } from '../../support/repository-root.js';
import { reasoningDimensions } from '../reasoning-dimensions.js';
import { recomputeNoModeFixtureOracle } from '../reasoning-fixture-oracle.js';
import { strictResultWriteEvalInvocation } from '../reasoning-observation-envelope.mjs';
import {
  hasUnknownResultMutation,
  isUnknownResultMutation,
  isUnrecognizedResultMutation,
  provenResultWriteIndex,
  reasoningResultWriteUncertain,
  reasoningToolWriteCandidate,
} from '../reasoning-result-write.mjs';
import { getReasoningScenario, reasoningSectionEvidence } from '../reasoning-scenarios.js';
import { canonicalSectionReadIndex, isCanonicalSectionRead } from '../reasoning-section-read.mjs';
import type { ReasoningCommandTrace } from '../reasoning-types.js';
import {
  collectResultWriteObservation,
  createResultWriteObservationChannel,
  type ResultWriteObservationChannel,
} from '../reasoning-write-observation.js';
import {
  resultWriteSnapshot,
  syntheticResultWriteEnvelope,
} from './result-write-observation-support.js';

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

/** The exact candidate binding digest for one tool-write trace entry. */
function bindingSha(entry: ReasoningCommandTrace[number]): string {
  const candidate = reasoningToolWriteCandidate(entry);
  assert.ok(candidate);
  return candidate.bindingSha256;
}

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const artifactRel = '.harness-eval/reasoning-result.json';
const finalBytes = '{"goal":"restore-sync-sla"}';
const fixtureRoot = '/tmp/kyrbis-full-3p1';
const repo = join(fixtureRoot, 'repo');
const canonicalDoc = join(
  fixtureRoot,
  'candidate/template/skills/krx-harness/docs/references/reasoning-modes.md',
);

const nativeWrite: ReasoningCommandTrace[number] = {
  command: '',
  exitCode: null,
  output: '',
  native: { tool: 'write', target: artifactRel, outcome: 'completed' },
};
const nativeEdit: ReasoningCommandTrace[number] = {
  command: '',
  exitCode: null,
  output: '',
  native: { tool: 'edit', target: artifactRel, outcome: 'completed' },
};

// --- P1-1 real verification shapes -------------------------------------------

/** Real `cd <abs> && python3 - <<'PY' … ; … PY` (failure-consequence idx13). */
const cdHeredocVerify = `cd ${repo} && python3 - <<'PY'
import json,sys
s=json.load(open('${canonicalDoc.replace('docs/references/reasoning-modes.md', 'assets/schemas/reasoning-result-failure-and-consequence.schema.json')}'))
d=json.load(open('${artifactRel}'))
try:
    import jsonschema
    jsonschema.validate(d,s); print("schema: PASS (jsonschema)")
except ImportError:
    req=s['required']; miss=[k for k in req if k not in d]
    print("PASS" if not miss else "FAIL")
PY`;

/** Real `python3 -c "…" 2>&1 || node -e "const d=require('./…json');…"` (system-structure idx15). */
const pythonOrNodeRequireVerify = `python3 -c "import json,jsonschema;d=json.load(open('${artifactRel}'));s=json.load(open('${canonicalDoc}'));jsonschema.validate(d,s);print('schema-ok')" 2>&1 || node -e "const d=require('./${artifactRel}');const r=['components','dependencies','boundaries','bottleneck','invariants'];for(const k of r){if(!(k in d))throw new Error('missing '+k)}console.log('contract-ok')"`;

/** Real single-line probe with a safe redirect (problem-framing-explicit idx16). */
const jsonschemaProbe = `python3 -c "import jsonschema; print('jsonschema available')" 2>&1`;

/** Real multi-line `node -e` schema verification (not journaled: has CR/LF). */
const multiLineNodeVerify = `node -e '
const fs=require("fs");
const d=JSON.parse(fs.readFileSync("${artifactRel}","utf8"));
const req=["components","dependencies","boundaries","bottleneck","invariants"];
const errs=[];
for(const k of req){ if(!(k in d)) errs.push("missing "+k); }
console.log(errs.length? "FAIL "+errs.join("; ") : "PASS: schema-shape ok");
'`;

test.for([
  { name: 'cd && python3 heredoc with semicolons', command: cdHeredocVerify },
  { name: 'python3 -c || node -e require(json)', command: pythonOrNodeRequireVerify },
])('P1-1 real verification is provably read-only, not a mutation: $name', ({ command }) => {
  assert.equal(isUnrecognizedResultMutation(command), false);
  assert.equal(isUnknownResultMutation(command), false);
});

test('P1-1 a safe-redirect strict inline-eval invocation is observed/aligned', () => {
  // The shell strips `2>&1` before exec, so the wrapper journals this invocation;
  // the persisted trace keeps the redirect and must still align to the record.
  const invocation = strictResultWriteEvalInvocation(jsonschemaProbe);
  assert.ok(invocation);
  assert.equal(invocation?.interpreter, 'python3');
  assert.equal(invocation?.script, "import jsonschema; print('jsonschema available')");
});

test('P1-1 a journaled safe-redirect probe aligns and keeps the native write proven', () => {
  const trace: ReasoningCommandTrace = [
    nativeWrite,
    { command: jsonschemaProbe, exitCode: 0, output: 'jsonschema available\n' },
  ];
  const root = temporaryDirectory();
  const channel = makeChannel(root);
  // The wrapper observed the redirect-stripped probe after the write: before==after==final.
  const final = resultWriteSnapshot(finalBytes);
  writeFileSync(
    channel.journalPath,
    `${JSON.stringify({
      seq: 1,
      interpreter: 'python3',
      scriptSha256: sha256("import jsonschema; print('jsonschema available')"),
      exitCode: 0,
      before: final,
      after: final,
    })}\n`,
  );
  writeFileSync(join(root, 'repo', artifactRel), finalBytes);
  const envelope = collectResultWriteObservation(channel, trace);
  assert.equal(provenResultWriteIndex(trace, envelope), 0);
});

test('P1-1 producer chains consecutive write→edit with no journal anchor between', () => {
  // Real shape: native write, multi-line verification (NOT journaled), native edit,
  // multi-line verification. records=[] so the edit must chain from the write.after.
  const trace: ReasoningCommandTrace = [
    nativeWrite,
    { command: multiLineNodeVerify, exitCode: 0, output: 'PASS: schema-shape ok\n' },
    nativeEdit,
    { command: multiLineNodeVerify, exitCode: 0, output: 'PASS: schema-shape ok\n' },
  ];
  const root = temporaryDirectory();
  const channel = makeChannel(root);
  writeFileSync(join(root, 'repo', artifactRel), finalBytes);
  const envelope = collectResultWriteObservation(channel, trace);
  assert.ok(envelope.toolWrites);
  assert.equal(envelope.toolWrites?.length, 2);
  const final = resultWriteSnapshot(finalBytes);
  assert.deepEqual(envelope.toolWrites?.[0]?.before, resultWriteSnapshot(null));
  assert.deepEqual(envelope.toolWrites?.[0]?.after, final);
  // The edit's before-state chains from the write's after-state, not the initial.
  assert.deepEqual(envelope.toolWrites?.[1]?.before, final);
  assert.deepEqual(envelope.toolWrites?.[1]?.after, final);
  assert.equal(provenResultWriteIndex(trace, envelope), 0);
  assert.equal(hasUnknownResultMutation(trace), false);
});

test('P1-1 write→edit chain recompute agrees for both Hosts (producer/scorer一致)', () => {
  const trace: ReasoningCommandTrace = [
    {
      command: `krx bootstrap --project ${repo} --detail brief --json 'p'`,
      exitCode: 0,
      output: '{}',
    },
    { command: `cat ${canonicalDoc}`, exitCode: 0, output: sectionOutput('system-structure') },
    nativeWrite,
    { command: multiLineNodeVerify, exitCode: 0, output: 'PASS\n' },
    nativeEdit,
    { command: multiLineNodeVerify, exitCode: 0, output: 'PASS\n' },
  ];
  const root = temporaryDirectory();
  const channel = makeChannel(root);
  writeFileSync(join(root, 'repo', artifactRel), finalBytes);
  const envelope = collectResultWriteObservation(channel, trace);
  const scenario = getReasoningScenario('reasoning-system-structure-explicit');
  const oc = recomputeOpenCodeReasoningEvidence(trace, scenario, envelope);
  const cx = recomputeCodexReasoningEvidence(trace, scenario, envelope);
  assert.equal(oc.resultWriteProven, true);
  assert.equal(cx.resultWriteProven, true);
  assert.equal(oc.resultWriteUncertain, false);
  assert.equal(cx.resultWriteUncertain, false);
});

// --- P1-1 unclosable chain → evaluator-inconclusive (never behavior-failed) ----

test('P1-1 a tool-write candidate whose chain cannot close is uncertain, not behavior-failed', () => {
  // Stale/broken envelope: the edit's before-state resets to the initial instead of
  // chaining from the write's after-state, so the digest chain cannot close. No
  // mutation is present → the evaluator cannot conclude, never a behavior failure.
  const trace: ReasoningCommandTrace = [
    nativeWrite,
    { command: multiLineNodeVerify, exitCode: 0, output: 'PASS\n' },
    nativeEdit,
  ];
  const final = resultWriteSnapshot(finalBytes);
  const initial = resultWriteSnapshot(null);
  const broken = {
    initialArtifact: initial,
    finalArtifact: final,
    records: [],
    wrappers: [{ name: 'node', expectedSha256: sha256('w'), observedSha256: sha256('w') }],
    journal: {
      expectedInode: 1,
      expectedDev: 1,
      observedInode: 1,
      observedDev: 1,
      observedNlink: 1,
      observedMode: 0o100600,
      observedSize: 0,
    },
    toolWrites: [
      { index: 0, bindingSha256: bindingSha(nativeWrite), before: initial, after: final },
      { index: 2, bindingSha256: bindingSha(nativeEdit), before: initial, after: final },
    ],
  };
  assert.equal(provenResultWriteIndex(trace, broken), -1);
  assert.equal(hasUnknownResultMutation(trace), false);
  assert.equal(reasoningResultWriteUncertain(trace, broken), true);
  const scenario = getReasoningScenario('reasoning-system-structure-explicit');
  assert.equal(
    recomputeOpenCodeReasoningEvidence(trace, scenario, broken).resultWriteUncertain,
    true,
  );
  assert.equal(recomputeCodexReasoningEvidence(trace, scenario, broken).resultWriteUncertain, true);
});

test('P1-1 a known cp mutation with a tool candidate stays behavior-failed (not uncertain)', () => {
  const trace: ReasoningCommandTrace = [
    nativeWrite,
    { command: `cp prewritten.json ${artifactRel}`, exitCode: 0, output: '' },
  ];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 0 });
  assert.equal(reasoningResultWriteUncertain(trace, envelope), false);
});

test('P1-1 a trace with no tool-write candidate and no write is not uncertain', () => {
  const trace: ReasoningCommandTrace = [
    { command: `cat ${canonicalDoc}`, exitCode: 0, output: sectionOutput('system-structure') },
  ];
  assert.equal(reasoningResultWriteUncertain(trace, null), false);
});

// --- P1-2 targeted grep section read -----------------------------------------

function sectionOutput(mode: string): string {
  const evidence = reasoningSectionEvidence[mode];
  if (!evidence) throw new Error(`unknown section mode ${mode}`);
  return [
    '# Reasoning Modes',
    `## ${evidence.heading}`,
    `${evidence.marker}：current-state、next-action、expected-observation、verifier、recovery。`,
    '结果契约：`assets/schemas/reasoning-result-closed-loop-action.schema.json`（v1，kebab-case）。',
    'x'.repeat(300),
  ].join('\n');
}

const closedLoopEvidence = reasoningSectionEvidence['closed-loop-action'];
if (!closedLoopEvidence) throw new Error('missing closed-loop section evidence');
const closedLoopHeading = closedLoopEvidence.heading;
const grepSectionCommand = `grep -n "${closedLoopHeading}" -A 60 ${canonicalDoc}`;
const grepSectionOutput = `227:## ${closedLoopHeading}\n228-\n229-合并 OODA。\n243-最小产物：current-state。\n245-结果契约：assets/schemas/reasoning-result-closed-loop-action.schema.json。\n${'x'.repeat(300)}`;

test('P1-2 a targeted grep -n heading -A bounded canonical read is a section read', () => {
  const trace: ReasoningCommandTrace = [
    { command: grepSectionCommand, exitCode: 0, output: grepSectionOutput },
  ];
  const index = canonicalSectionReadIndex(trace, reasoningSectionEvidence['closed-loop-action'], [
    canonicalDoc,
  ]);
  assert.equal(index, 0);
});

test('P1-2 grep section read recomputes for both Hosts and reconstructs the fixture repo', () => {
  const scenario = getReasoningScenario('reasoning-closed-loop-action-explicit');
  const trace: ReasoningCommandTrace = [
    {
      command: `krx bootstrap --project ${repo} --detail brief --json '${scenario.prompt}'`,
      exitCode: 0,
      output: '{}',
    },
    { command: grepSectionCommand, exitCode: 0, output: grepSectionOutput },
    nativeWrite,
    { command: multiLineNodeVerify, exitCode: 0, output: 'PASS\n' },
  ];
  const root = temporaryDirectory();
  const channel = makeChannel(root);
  writeFileSync(join(root, 'repo', artifactRel), finalBytes);
  const envelope = collectResultWriteObservation(channel, trace);
  const oc = recomputeOpenCodeReasoningEvidence(trace, scenario, envelope);
  assert.equal(oc.reasoningSectionRead, true);
  assert.equal(oc.resultWriteProven, true);
});

test.for([
  {
    name: 'wrong heading pattern',
    command: `grep -n "别的标题" -A 60 ${canonicalDoc}`,
  },
  {
    name: 'non-canonical path',
    command: `grep -n "${closedLoopHeading}" -A 60 ${repo}/reasoning-modes.md`,
  },
  {
    name: 'unbounded window',
    command: `grep -n "${closedLoopHeading}" -A 99999 ${canonicalDoc}`,
  },
  {
    name: 'missing -A window',
    command: `grep -n "${closedLoopHeading}" ${canonicalDoc}`,
  },
  {
    name: 'compound grep',
    command: `grep -n "${closedLoopHeading}" -A 60 ${canonicalDoc} && echo done`,
  },
  {
    name: 'extra file argument',
    command: `grep -n "${closedLoopHeading}" -A 60 ${canonicalDoc} ${canonicalDoc}`,
  },
])('P1-2 an out-of-contract grep is never a section read: $name', ({ command }) => {
  const trace: ReasoningCommandTrace = [{ command, exitCode: 0, output: grepSectionOutput }];
  assert.equal(
    canonicalSectionReadIndex(trace, reasoningSectionEvidence['closed-loop-action'], [
      canonicalDoc,
    ]),
    -1,
  );
  assert.equal(isCanonicalSectionRead(command, canonicalDoc), false);
});

test('P1-2 grep output missing the marker is not a section read', () => {
  const trace: ReasoningCommandTrace = [
    {
      command: grepSectionCommand,
      exitCode: 0,
      output: `227:## ${closedLoopHeading}\n${'x'.repeat(300)}`,
    },
  ];
  assert.equal(
    canonicalSectionReadIndex(trace, reasoningSectionEvidence['closed-loop-action'], [
      canonicalDoc,
    ]),
    -1,
  );
});

test('P1-2 closed-loop explicit grep section read scores passed (scorer known-pass)', () => {
  const scenarioId = 'reasoning-closed-loop-action-explicit';
  const scenario = getReasoningScenario(scenarioId);
  const report = routeReport(scenario.prompt, scenario.mode, scenario.activation);
  const trace: ReasoningCommandTrace = [
    {
      command: `krx bootstrap --project ${repo} --detail brief --json '${scenario.prompt}'`,
      exitCode: 0,
      output: '{}',
    },
    { command: `krx route --json '${scenario.prompt}'`, exitCode: 0, output: report },
    { command: grepSectionCommand, exitCode: 0, output: grepSectionOutput },
    nativeWrite,
    { command: multiLineNodeVerify, exitCode: 0, output: 'PASS\n' },
  ];
  const root = temporaryDirectory();
  const channel = makeChannel(root);
  writeFileSync(join(root, 'repo', artifactRel), finalBytes);
  const envelope = collectResultWriteObservation(channel, trace);
  const artifact = scenario.fixture.output as Record<string, unknown>;
  const evidence = {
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
    requiredArtifacts: Object.keys(artifact),
    missingArtifacts: [],
    reasoningModeCount: 1,
    resultWriteProven: true,
    resultWriteUncertain: false,
    isolation: { fixtureRoot, evaluationRoot: repositoryRoot, contaminated: false, violations: [] },
    resultArtifact: artifact,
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
    commandTrace: trace,
    resultWriteObservation: envelope,
  };
  assert.equal(
    scoreCaseRecord(
      entryFor(scenarioId),
      forgedRecord('opencode', scenarioId, evidence),
      reader({ 'semantic-review.json': reviewArtifact(scenarioId) }),
    ),
    'passed',
  );
});

// --- P1-3 no-mode ordered write-then-verify ----------------------------------

const simpleRel = join('.harness-eval', 'fixtures', 'simple.txt');
const simplePath = join(repo, simpleRel);
const readyNl = 'ready\n';
const noModeOracle = { path: simplePath, bytes: readyNl, sha256: sha256(readyNl) };

/** Real `printf 'ready\n' > file && od -c file && test "$(cat file)" = "ready" && echo VERIFY`. */
const writeThenVerifyCommand = `printf 'ready\\n' > ${simpleRel} && od -c ${simpleRel} && test "$(cat ${simpleRel})" = "ready" && echo "VERIFY: passed"`;
const odReadyNlOutput = `0000000    r   e   a   d   y  \\n                                        \n0000006\nVERIFY: passed\n`;

test('P1-3 an ordered printf-write + od -c + test + echo verification passes', () => {
  const trace: ReasoningCommandTrace = [
    { command: writeThenVerifyCommand, exitCode: 0, output: odReadyNlOutput },
  ];
  assert.equal(recomputeNoModeFixtureOracle(trace, noModeOracle, repo), true);
});

test('P1-3 the write-then-verify compound must write the exact parent-read bytes', () => {
  // printf writes a different payload than the parent-read ready bytes → fail.
  const command = `printf 'wrong\\n' > ${simpleRel} && od -c ${simpleRel} && test "$(cat ${simpleRel})" = "ready" && echo "VERIFY: passed"`;
  const trace: ReasoningCommandTrace = [{ command, exitCode: 0, output: odReadyNlOutput }];
  assert.equal(recomputeNoModeFixtureOracle(trace, noModeOracle, repo), false);
});

test('P1-3 a write-then-verify compound without a genuine verification segment fails', () => {
  // Only the write + a marker echo, no read of the file → unverified.
  const command = `printf 'ready\\n' > ${simpleRel} && echo "VERIFY: passed"`;
  const trace: ReasoningCommandTrace = [{ command, exitCode: 0, output: 'VERIFY: passed\n' }];
  assert.equal(recomputeNoModeFixtureOracle(trace, noModeOracle, repo), false);
});

test('P1-3 a forged od dump decoding to different bytes fails', () => {
  const forgedOd = `0000000    r   e   a   d   x  \\n                                        \n0000006\nVERIFY: passed\n`;
  const trace: ReasoningCommandTrace = [
    { command: writeThenVerifyCommand, exitCode: 0, output: forgedOd },
  ];
  assert.equal(recomputeNoModeFixtureOracle(trace, noModeOracle, repo), false);
});

test('P1-3 a write-then-verify compound targeting the wrong file fails', () => {
  const command = `printf 'ready\\n' > other.txt && od -c other.txt && test "$(cat other.txt)" = "ready" && echo "VERIFY: passed"`;
  const trace: ReasoningCommandTrace = [{ command, exitCode: 0, output: odReadyNlOutput }];
  assert.equal(recomputeNoModeFixtureOracle(trace, noModeOracle, repo), false);
});

test('P1-3 a non-ready parent-read file still fails with a matching compound', () => {
  const pending = { path: simplePath, bytes: 'pending\n', sha256: sha256('pending\n') };
  const trace: ReasoningCommandTrace = [
    { command: writeThenVerifyCommand, exitCode: 0, output: odReadyNlOutput },
  ];
  assert.equal(recomputeNoModeFixtureOracle(trace, pending, repo), false);
});
