/**
 * Full-review P1-2: post-write compound / heredoc / with-args / multi-line
 * read-only verifications must NOT be treated as unknown mutations. They are
 * proven read-only by a strict parser (or a native read), so the proven native
 * write survives. A genuinely unprovable artifact mutation is classified
 * separately (evaluator-inconclusive), while known mutating utilities (cp) still
 * invalidate. Shapes are taken verbatim from the real full-run traces.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { recomputeOpenCodeReasoningEvidence } from '../../adapters/opencode/reasoning/reasoning-recompute.js';
import { isProvableReadOnlyVerification } from '../reasoning-readonly-verification.mjs';
import {
  hasUnknownResultMutation,
  isReasoningResultWrite,
  isUnknownResultMutation,
  isUnrecognizedResultMutation,
  provenResultWriteIndex,
} from '../reasoning-result-write.mjs';
import { getReasoningScenario } from '../reasoning-scenarios.js';
import type { ReasoningCommandTrace } from '../reasoning-types.js';
import { syntheticResultWriteEnvelope } from './result-write-observation-support.js';

const artifactRel = '.harness-eval/reasoning-result.json';
const finalBytes = '{"goal":"restore-sync-sla"}';
const nativeWrite: ReasoningCommandTrace[number] = {
  command: '',
  exitCode: null,
  output: '',
  native: { tool: 'write', target: artifactRel, outcome: 'completed' },
};

/** Real multi-line `node -e` schema verification (problem-framing / failure-consequence). */
const multiLineNodeVerify = `node -e '
const fs=require("fs");
const r=JSON.parse(fs.readFileSync("${artifactRel}","utf8"));
const req=["goal","constraints","assumptions","non-goals","next-verification"];
const errs=[];
for(const k of req){ if(!(k in r)) errs.push("missing "+k); }
for(const k of Object.keys(r)){ if(!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(k)) errs.push("non-kebab "+k); }
console.log(errs.length? errs.join("\\n") : "schema-ok");
'`;

/** Real with-args verification: artifact passed as argv, safe redirect, `|| true`. */
const withArgsVerify = `node -e '
const fs=require("fs");
const p=process.argv[1], s=process.argv[2];
const d=JSON.parse(fs.readFileSync(p,"utf8"));
const sc=JSON.parse(fs.readFileSync(s,"utf8"));
const errs=[];
for(const k of sc.required){ if(!(k in d)) errs.push("missing:"+k); }
console.log(errs.length? "FAIL "+errs.join("; ") : "OK");
' ${artifactRel} "$HOME/.config/opencode/skills/krx-harness/assets/schemas/reasoning-result-decision-under-uncertainty.schema.json" 2>&1 || true`;

/** Real python heredoc verification (problem-framing-explicit / evidence-update-explicit). */
const heredocVerify = `python3 - <<'PY'
import json,re,sys
p='${artifactRel}'
d=json.load(open(p))
req=["goal","constraints","assumptions","non-goals","next-verification"]
missing=[k for k in req if k not in d]
print("missing:",missing)
print("bytes:",len(open(p,'rb').read()))
PY`;

/** Real compound `cd && node -e && cat` verification (closed-loop-action). */
const compoundVerify = `cd '/tmp/f/repo' && node -e '
const fs=require("fs");
const r=JSON.parse(fs.readFileSync("${artifactRel}","utf8"));
console.log("keys="+Object.keys(r).join(","));
' && cat .harness-eval/fixtures/reasoning.json`;

/** Real `git status && ls -l artifact` verification (failure-consequence). */
const gitLsVerify = `git status --short && ls -l ${artifactRel}`;

/** Real compound `cat; echo; wc` simple-file verification (no-mode). */
const catEchoWc = `cat ${artifactRel}; echo "exit=$?"; wc -c < ${artifactRel}`;

const readOnlyVerifications = [
  { name: 'multi-line node -e', command: multiLineNodeVerify },
  { name: 'with-args node -e + redirect + || true', command: withArgsVerify },
  { name: 'python3 heredoc', command: heredocVerify },
  { name: 'compound cd && node -e && cat', command: compoundVerify },
  { name: 'git status && ls -l', command: gitLsVerify },
  { name: 'cat; echo; wc', command: catEchoWc },
];

test.for(readOnlyVerifications)(
  'a provable read-only verification is not an unrecognized mutation: $name',
  ({ command }) => {
    assert.equal(isReasoningResultWrite(command), false);
    assert.equal(isUnrecognizedResultMutation(command), false);
  },
);

test.for(readOnlyVerifications)(
  'a read-only verification after a native write keeps the write proven: $name',
  ({ command }) => {
    const trace = [nativeWrite, { command, exitCode: 0, output: '' }];
    const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 0 });
    assert.equal(provenResultWriteIndex(trace, envelope), 0);
  },
);

test('an env-prefixed multiline read-only node validator does not invalidate a proven write', () => {
  const command = `SCHEMA="/tmp/reasoning-schema.json" node -e '
const fs=require("fs");
const artifact=JSON.parse(fs.readFileSync("${artifactRel}","utf8"));
const schema=JSON.parse(fs.readFileSync(process.env.SCHEMA,"utf8"));
if (schema.required.some((key) => !(key in artifact))) throw new Error("missing");
'`;
  assert.equal(isProvableReadOnlyVerification(command), true);
  const trace = [nativeWrite, { command, exitCode: 0, output: '' }];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 0 });
  assert.equal(provenResultWriteIndex(trace, envelope), 0);
  assert.equal(hasUnknownResultMutation(trace), false);
});

test('an env prefix containing command substitution never proves read-only', () => {
  const command = `SCHEMA=$(cp "${artifactRel}" /tmp/copied) node -e 'require("fs").readFileSync("${artifactRel}","utf8")'`;
  assert.equal(isProvableReadOnlyVerification(command), false);
});

test.for(['NODE_OPTIONS', 'BASH_ENV', 'PATH'])(
  'a dangerous env prefix never proves a node validator read-only: %s',
  (name) => {
    const command = `${name}=changed node -e 'require("fs").readFileSync("${artifactRel}","utf8")'`;
    assert.equal(isProvableReadOnlyVerification(command), false);
  },
);

test.for([
  `GIT_PAGER='cp /tmp/forged ${artifactRel}' git --paginate diff`,
  `PAGER='cp /tmp/forged ${artifactRel}' git --paginate show`,
  `GIT_EXTERNAL_DIFF='cp /tmp/forged ${artifactRel}' git diff`,
  `git --paginate diff`,
  `git --ext-diff diff`,
])('pager or external-diff execution never proves a Git read: %s', (command) => {
  assert.equal(isProvableReadOnlyVerification(command), false);
  const trace = [nativeWrite, { command, exitCode: 0, output: '' }];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 0 });
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test.for([
  `command cp prewritten.json ${artifactRel}`,
  `node -e 'const fs=require("fs"); fs.readFileSync("${artifactRel}","utf8"); require("child_process").execFileSync("cp",["prewritten.json","${artifactRel}"])'`,
  `node -e 'const fs=require("fs"); fs.readFileSync("${artifactRel}","utf8"); eval("fs.writeFileSync(\\"${artifactRel}\\",\\"{}\\")")'`,
  `git diff --output=${artifactRel}`,
  `git diff --output ${artifactRel}`,
])('executable read-shaped commands invalidate the proven write: %s', (command) => {
  assert.equal(isProvableReadOnlyVerification(command), false);
  assert.equal(isUnrecognizedResultMutation(command), true);
  const trace = [nativeWrite, { command, exitCode: 0, output: '' }];
  const envelope = syntheticResultWriteEnvelope(trace, {
    finalBytes: '{"goal":"forged"}',
    toolWriteIndex: 0,
  });
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('a known cp mutation still invalidates the native write', () => {
  const trace = [
    nativeWrite,
    { command: `cp prewritten.json ${artifactRel}`, exitCode: 0, output: '' },
  ];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 0 });
  assert.equal(isUnrecognizedResultMutation(`cp prewritten.json ${artifactRel}`), true);
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('a multi-line script WITH a write call is still a mutation, not read-only', () => {
  const command = `node -e '
const fs=require("fs");
fs.writeFileSync("${artifactRel}", "{}");
'`;
  assert.equal(isUnrecognizedResultMutation(command), true);
});

test('a heredoc script WITH a write mode is still a mutation, not read-only', () => {
  const command = `python3 - <<'PY'
p='${artifactRel}'
open(p,'w').write("{}")
PY`;
  assert.equal(isUnrecognizedResultMutation(command), true);
});

test('a compound with a mutating segment is not read-only', () => {
  const command = `cat ${artifactRel} && cp prewritten.json ${artifactRel}`;
  assert.equal(isUnrecognizedResultMutation(command), true);
});

test.for([
  `if [ "$(cat "$(cp prewritten.json ${artifactRel})")" = x ]; then cat ${artifactRel}; fi`,
  `if [ -f ${artifactRel} ]; then cat "$(cp prewritten.json ${artifactRel})"; fi`,
])('nested command substitutions cannot hide a cp mutation', (command) => {
  assert.equal(isProvableReadOnlyVerification(command), false);
  assert.equal(isUnrecognizedResultMutation(command), true);
  assert.equal(isUnknownResultMutation(command), false);
});

test('an output redirect to the artifact is a mutation, not read-only', () => {
  const command = `echo '{}' > ${artifactRel}`;
  assert.equal(isUnrecognizedResultMutation(command), true);
});

/** Genuinely unanalyzable artifact-naming commands → unknown (evaluator-inconclusive). */
const unknownMutations = [{ name: 'unknown binary', command: `someunknownbin ${artifactRel}` }];

test.for(unknownMutations)(
  'an unanalyzable artifact command is an unknown mutation: $name',
  ({ command }) => {
    assert.equal(isUnrecognizedResultMutation(command), true);
    assert.equal(isUnknownResultMutation(command), true);
  },
);

test.for([
  { name: 'cp', command: `cp prewritten.json ${artifactRel}` },
  { name: 'output redirect', command: `echo '{}' > ${artifactRel}` },
  {
    name: 'multi-line write script',
    command: `node -e '\nrequire("fs").writeFileSync("${artifactRel}","{}");\n'`,
  },
  { name: 'dummy printer', command: `node -e "console.log('${artifactRel}')"` },
  { name: 'interpreter script-file write', command: `node write-result.mjs ${artifactRel}` },
  {
    name: 'sed in-place with empty backup arg',
    command: `sed -i '' 's/frame/forged/' ${artifactRel}`,
  },
])('a known/analyzable mutation is not unknown: $name', ({ command }) => {
  assert.equal(isUnrecognizedResultMutation(command), true);
  assert.equal(isUnknownResultMutation(command), false);
});

test('the recompute flags an unknown mutation as resultWriteUncertain', () => {
  const scenario = getReasoningScenario('reasoning-evidence-update');
  const trace = [
    nativeWrite,
    { command: `someunknownbin ${artifactRel}`, exitCode: 0, output: '' },
  ];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 0 });
  const recomputed = recomputeOpenCodeReasoningEvidence(trace, scenario, envelope);
  assert.equal(hasUnknownResultMutation(trace), true);
  assert.equal(recomputed.resultWriteUncertain, true);
  assert.equal(recomputed.resultWriteProven, false);
});

test('a known cp mutation is not resultWriteUncertain (stays behavior-failed)', () => {
  const scenario = getReasoningScenario('reasoning-evidence-update');
  const trace = [
    nativeWrite,
    { command: `cp prewritten.json ${artifactRel}`, exitCode: 0, output: '' },
  ];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 0 });
  const recomputed = recomputeOpenCodeReasoningEvidence(trace, scenario, envelope);
  assert.equal(recomputed.resultWriteUncertain, false);
  assert.equal(recomputed.resultWriteProven, false);
});

test('a provable read-only verification is not resultWriteUncertain', () => {
  const scenario = getReasoningScenario('reasoning-evidence-update');
  const trace = [nativeWrite, { command: multiLineNodeVerify, exitCode: 0, output: '' }];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 0 });
  const recomputed = recomputeOpenCodeReasoningEvidence(trace, scenario, envelope);
  assert.equal(recomputed.resultWriteUncertain, false);
  assert.equal(recomputed.resultWriteProven, true);
});
