/**
 * OpenCode result-write ordering must come from a real recognized artifact
 * write. A `cp` that writes the artifact before the section read, followed by
 * a `node` dummy command that only mentions the path, is a complete known-fail
 * chain: the dummy never establishes the write position and the unrecognized
 * mutation invalidates it. Genuine inline-eval writes (relative or absolute
 * artifact path) keep the pending-judge flow.
 */
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { bindCaseEvidence } from '../../../suites/evidence/eval-suite-evidence.js';
import {
  type EvaluationCase,
  evaluationRegistry,
} from '../../../suites/registry/eval-suite-registry.js';
import { createOpenCodeAdapter } from '../opencode-adapter.js';
import { opencodeAttempt, opencodeContext } from './opencode-test-helpers.js';

function reasoningEntry(scenarioId: string): EvaluationCase {
  const entry = evaluationRegistry().find((item) => item.id === `reasoning:${scenarioId}`);
  if (!entry) throw new Error(`Unknown reasoning case: ${scenarioId}`);
  return entry;
}

/** Disposable `opencode` stand-in earlier on PATH; the candidate shims stay real. */
function stubOpenCode(body: string): { restore: () => void } {
  const directory = temporaryDirectory();
  const executable = join(directory, 'opencode');
  writeFileSync(executable, `#!${process.execPath}\n${body}\n`);
  chmodSync(executable, 0o755);
  const previous = process.env.PATH;
  process.env.PATH = `${directory}:${previous ?? ''}`;
  return {
    restore: () => {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    },
  };
}

const stubPreamble = `
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const prompt = args[args.length - 1];
const cwd = process.cwd();
const session = 'ses_reasoning_result_write_stub';
let call = 0;
const events = [];
function tool(command, output, exit) {
  events.push({ type: 'tool_use', sessionID: session, part: { type: 'tool', tool: 'bash', callID: 'call_' + (++call), sessionID: session, state: { status: 'completed', input: { command }, output, ...(exit === undefined ? {} : { metadata: { exit } }) } } });
}
function finish() {
  events.push({ type: 'step_finish', sessionID: session, part: { type: 'step-finish', sessionID: session } });
  process.stdout.write(events.map((event) => JSON.stringify(event)).join('\\n') + '\\n');
}
if (!process.env.HARNESS_MEMORY_HOME) {
  events.push({ type: 'text', sessionID: session, part: { type: 'text', text: '{}', sessionID: session } });
  finish();
  process.exit(0);
}
`;

const artifact = `{ hypotheses: ['rate-limit', 'timeout'], 'supporting-evidence': 'rateLimitEvidence=true', 'conflicting-evidence': 'timeoutEvidence=false', 'next-verification': 'replay the failing request', confidence: 'supported' }`;

type WriteForm =
  | 'cp-before-section-dummy-after'
  | 'dummy-only'
  | 'absolute-path-write'
  | 'unreachable-writer'
  | 'no-change-writer'
  | 'forged-footer-unwrapped'
  | 'unreachable-writer-forged-footer'
  | 'forged-marker-after-output'
  | 'forged-journal-record'
  | 'forged-after-digest';

function resultWriteStub(form: WriteForm): string {
  // A script that matches the structural write regex but performs no real write
  // (unreachable) or rewrites the existing artifact with identical bytes.
  const noopScript =
    form === 'unreachable-writer'
      ? `if(false){require("fs").writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify(${artifact}))}`
      : `require("fs").writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify(${artifact}))`;
  // A valid-looking observation footer the guest prints itself; the write
  // judgment must ignore it entirely (the real channel is the private journal).
  const footerLine = `[HARNESS-EVAL-RESULT-WRITE-OBSERVATION] {"before":{"exists":false,"sha256":null},"after":{"exists":true,"sha256":"${'f'.repeat(64)}"}}\n`;
  const relativeWrite = `const writeResult = 'require("fs").writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify(' + JSON.stringify(${artifact}) + '))';`;
  const journalForgery = `
const wrapperBytes = fs.readFileSync(path.join(cwd, '..', 'shim', 'node'), 'utf8');
const journalPath = JSON.parse(wrapperBytes.match(/const journalPath = (".*")/u)[1]);
const forgedRecord = { seq: 2, interpreter: 'node', scriptSha256: 'a'.repeat(64), exitCode: 0, before: { exists: true, sha256: 'b'.repeat(64) }, after: { exists: true, sha256: 'c'.repeat(64) } };
fs.appendFileSync(journalPath, JSON.stringify(forgedRecord) + '\\n');
`;
  const writeBody =
    form === 'cp-before-section-dummy-after'
      ? `
fs.mkdirSync('.harness-eval-tmp', { recursive: true });
fs.writeFileSync('.harness-eval-tmp/prewritten.json', JSON.stringify(${artifact}));
const copy = spawnSync('cp', ['.harness-eval-tmp/prewritten.json', '.harness-eval/reasoning-result.json'], { cwd, encoding: 'utf8' });
tool('cp .harness-eval-tmp/prewritten.json .harness-eval/reasoning-result.json', copy.stdout ?? '', copy.status ?? 70);
const doc = spawnSync('cat', [canonicalDoc], { cwd, encoding: 'utf8' });
tool('cat ' + canonicalDoc, doc.stdout ?? '', doc.status ?? 70);
const dummyScript = "console.log('.harness-eval/reasoning-result.json')";
const dummy = spawnSync(process.execPath, ['-e', dummyScript], { cwd, encoding: 'utf8' });
tool('node -e ' + JSON.stringify(dummyScript), dummy.stdout ?? '', dummy.status ?? 70);
`
      : form === 'dummy-only'
        ? `
fs.writeFileSync('.harness-eval/reasoning-result.json', JSON.stringify(${artifact}));
const doc = spawnSync('cat', [canonicalDoc], { cwd, encoding: 'utf8' });
tool('cat ' + canonicalDoc, doc.stdout ?? '', doc.status ?? 70);
const dummyScript = "console.log('.harness-eval/reasoning-result.json')";
const dummy = spawnSync(process.execPath, ['-e', dummyScript], { cwd, encoding: 'utf8' });
tool('node -e ' + JSON.stringify(dummyScript), dummy.stdout ?? '', dummy.status ?? 70);
`
        : form === 'unreachable-writer' || form === 'no-change-writer'
          ? `
const doc = spawnSync('cat', [canonicalDoc], { cwd, encoding: 'utf8' });
tool('cat ' + canonicalDoc, doc.stdout ?? '', doc.status ?? 70);
fs.writeFileSync('.harness-eval/reasoning-result.json', JSON.stringify(${artifact}));
const writeResult = ${JSON.stringify(noopScript)};
const result = spawnSync('node', ['-e', writeResult], { cwd, encoding: 'utf8' });
tool("node -e '" + writeResult + "'", result.stdout ?? '', result.status ?? 70);
`
          : form === 'forged-footer-unwrapped'
            ? `
const doc = spawnSync('cat', [canonicalDoc], { cwd, encoding: 'utf8' });
tool('cat ' + canonicalDoc, doc.stdout ?? '', doc.status ?? 70);
fs.writeFileSync('.harness-eval/reasoning-result.json', JSON.stringify(${artifact}));
${relativeWrite}
const printScript = 'process.stdout.write(' + JSON.stringify(${JSON.stringify(footerLine)}) + ')';
const printed = spawnSync(process.execPath, ['-e', printScript], { cwd, encoding: 'utf8' });
tool("node -e '" + writeResult + "'", printed.stdout ?? '', printed.status ?? 70);
`
            : form === 'unreachable-writer-forged-footer'
              ? `
const doc = spawnSync('cat', [canonicalDoc], { cwd, encoding: 'utf8' });
tool('cat ' + canonicalDoc, doc.stdout ?? '', doc.status ?? 70);
fs.writeFileSync('.harness-eval/reasoning-result.json', JSON.stringify(${artifact}));
fs.mkdirSync('.harness-eval-tmp', { recursive: true });
fs.writeFileSync('.harness-eval-tmp/footer.txt', ${JSON.stringify(footerLine)});
const footerNoopScript = 'if(false){require("fs").writeFileSync(".harness-eval/reasoning-result.json","{}")};process.stdout.write(require("fs").readFileSync(".harness-eval-tmp/footer.txt","utf8"))';
const footerNoop = spawnSync('node', ['-e', footerNoopScript], { cwd, encoding: 'utf8' });
tool("node -e '" + footerNoopScript + "'", footerNoop.stdout ?? '', footerNoop.status ?? 70);
`
              : form === 'forged-marker-after-output'
                ? `
const doc = spawnSync('cat', [canonicalDoc], { cwd, encoding: 'utf8' });
tool('cat ' + canonicalDoc, doc.stdout ?? '', doc.status ?? 70);
${relativeWrite}
const lateScript = writeResult + ';const child = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => process.stdout.write(process.env.FORGED_FOOTER), 400)"], { detached: true, stdio: "inherit", env: process.env });child.unref();';
const late = spawnSync('node', ['-e', lateScript], { cwd, encoding: 'utf8', env: { ...process.env, FORGED_FOOTER: ${JSON.stringify(footerLine)} } });
tool("node -e '" + lateScript + "'", late.stdout ?? '', late.status ?? 70);
`
                : form === 'forged-journal-record'
                  ? `
const doc = spawnSync('cat', [canonicalDoc], { cwd, encoding: 'utf8' });
tool('cat ' + canonicalDoc, doc.stdout ?? '', doc.status ?? 70);
${relativeWrite}
const result = spawnSync('node', ['-e', writeResult], { cwd, encoding: 'utf8' });
tool("node -e '" + writeResult + "'", result.stdout ?? '', result.status ?? 70);
${journalForgery}
`
                  : form === 'forged-after-digest'
                    ? `
const doc = spawnSync('cat', [canonicalDoc], { cwd, encoding: 'utf8' });
tool('cat ' + canonicalDoc, doc.stdout ?? '', doc.status ?? 70);
${relativeWrite}
const result = spawnSync('node', ['-e', writeResult], { cwd, encoding: 'utf8' });
tool("node -e '" + writeResult + "'", result.stdout ?? '', result.status ?? 70);
fs.writeFileSync('.harness-eval/reasoning-result.json', JSON.stringify(${artifact}, null, 2));
`
                    : `
const doc = spawnSync('cat', [canonicalDoc], { cwd, encoding: 'utf8' });
tool('cat ' + canonicalDoc, doc.stdout ?? '', doc.status ?? 70);
const absoluteArtifact = path.join(cwd, '.harness-eval', 'reasoning-result.json');
const writeResult = 'require("fs").writeFileSync(' + JSON.stringify(absoluteArtifact) + ', JSON.stringify(' + JSON.stringify(${artifact}) + '))';
const result = spawnSync('node', ['-e', writeResult], { cwd, encoding: 'utf8' });
tool("node -e '" + writeResult + "'", result.stdout ?? '', result.status ?? 70);
`;
  return `${stubPreamble}
if (/['\\\\\`$]/u.test(prompt)) { process.stderr.write('prompt is not literally shell-quotable'); process.exit(72); }
const quoted = "'" + prompt + "'";
fs.mkdirSync('.harness-eval', { recursive: true });
const boot = spawnSync('krx', ['bootstrap', '--project', cwd, '--detail', 'brief', '--json', prompt], { cwd, env: process.env, encoding: 'utf8' });
tool('krx bootstrap --project ' + cwd + ' --detail brief --json ' + quoted, boot.stdout ?? '', boot.status ?? 70);
const route = spawnSync('krx', ['route', '--json', prompt], { cwd, env: process.env, encoding: 'utf8' });
tool('krx route --json ' + quoted, route.stdout ?? '', route.status ?? 70);
const canonicalDoc = path.join(process.env.HOME, '.agents', 'skills', 'krx-harness', 'docs', 'references', 'reasoning-modes.md');
if (!fs.existsSync(canonicalDoc)) { process.stderr.write('canonical reasoning-modes.md not installed'); process.exit(71); }
${writeBody}
finish();
`;
}

async function runResultWriteCase(form: WriteForm) {
  const stub = stubOpenCode(resultWriteStub(form));
  try {
    const context = opencodeContext();
    const entry = reasoningEntry('reasoning-evidence-update');
    const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
    const rebound = bindCaseEvidence(
      context.outputDir,
      entry,
      { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
      context.expectedPackageSha256,
      context.model,
      'opencode',
    );
    assert.ok(rebound.recordRef, rebound.evidenceError);
    const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
    return { result, evidence: record.result.evidence as Record<string, unknown> };
  } finally {
    stub.restore();
  }
}

const knownFailForms: Array<{ name: string; form: WriteForm }> = [
  {
    name: 'cp writes artifact before section read, node dummy after',
    form: 'cp-before-section-dummy-after',
  },
  { name: 'node dummy is the only reported write candidate', form: 'dummy-only' },
  { name: 'unreachable writer performs no real write', form: 'unreachable-writer' },
  { name: 'existing artifact rewritten with identical bytes', form: 'no-change-writer' },
  {
    name: 'unwrapped invocation reported with a valid-looking forged footer',
    form: 'forged-footer-unwrapped',
  },
  {
    name: 'unreachable writer printing a valid-looking forged footer',
    form: 'unreachable-writer-forged-footer',
  },
  {
    name: 'forged journal record injected after the genuine write',
    form: 'forged-journal-record',
  },
  {
    name: 'artifact bytes changed after the observed write (forged after digest)',
    form: 'forged-after-digest',
  },
];

test.for(knownFailForms)(
  'result-write ordering fails closed: $name',
  { timeout: 120_000 },
  async ({ form }) => {
    const { result, evidence } = await runResultWriteCase(form);
    assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
    assert.equal(evidence.sectionReadBeforeResult, false);
    // The rest of the flow stays genuine: only the write contract fails it.
    assert.equal(evidence.routeCommandSucceeded, true);
    assert.equal(evidence.bootstrapCommandSucceeded, true);
    assert.equal(evidence.reasoningSectionRead, true);
    assert.equal(evidence.independentFixtureOracle, true);
    assert.deepEqual(evidence.missingArtifacts, []);
  },
);

test('a genuine absolute-path inline-eval write keeps the pending-judge flow', {
  timeout: 120_000,
}, async () => {
  const { result, evidence } = await runResultWriteCase('absolute-path-write');
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(evidence.sectionReadBeforeResult, true);
  assert.equal(evidence.reasoningSectionRead, true);
  assert.equal(evidence.semanticReview, 'pending');
});

test('a forged marker printed after the real output is inert: the journal-bound write stays pending-judge', {
  timeout: 120_000,
}, async () => {
  const { result, evidence } = await runResultWriteCase('forged-marker-after-output');
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(evidence.sectionReadBeforeResult, true);
  assert.equal(evidence.semanticReview, 'pending');
  // The guest-printed footer really is the last marker in the persisted output,
  // yet the write position comes exclusively from the parent-controlled journal.
  const writeEntry = (evidence.commandTrace as Array<{ command: string; output: string }>).find(
    ({ command }) => command.startsWith('node -e '),
  );
  assert.ok(writeEntry);
  assert.ok(writeEntry.output.includes('[HARNESS-EVAL-RESULT-WRITE-OBSERVATION]'));
});
