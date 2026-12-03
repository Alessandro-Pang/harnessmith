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

type SectionForm =
  | 'cat'
  | 'head-lines'
  | 'tail-lines'
  | 'node-forge'
  | 'extra-args'
  | 'ambient-copy';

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
const session = 'ses_reasoning_section_stub';
let call = 0;
const events = [];
function tool(command, output, exit) {
  events.push({ type: 'tool_use', sessionID: session, part: { type: 'tool', tool: 'bash', callID: 'call_' + (++call), sessionID: session, state: { status: 'completed', input: { command }, output, ...(exit === undefined ? {} : { metadata: { exit } }) } } });
}
function finish() {
  events.push({ type: 'step_finish', sessionID: session, part: { type: 'step-finish', sessionID: session } });
  process.stdout.write(events.map((event) => JSON.stringify(event)).join('\\n') + '\\n');
}
// The semantic judge turn runs without the fixture Harness env; answer with an
// empty advisory decision so the shared calibration gate stays fail-closed.
if (!process.env.HARNESS_MEMORY_HOME) {
  events.push({ type: 'text', sessionID: session, part: { type: 'text', text: '{}', sessionID: session } });
  finish();
  process.exit(0);
}
`;

/**
 * The reported section-read command/output pair under test. Forgery cases keep
 * a genuine-looking output (heading + marker + >=256 bytes) so only the strict
 * command contract can reject them.
 */
function sectionReadBody(form: SectionForm): string {
  switch (form) {
    case 'head-lines':
      return `
const doc = spawnSync('head', ['-n', '150', docPath], { cwd, encoding: 'utf8' });
tool('head -n 150 ' + docPath, doc.stdout ?? '', doc.status ?? 70);
`;
    case 'tail-lines':
      return `
const doc = spawnSync('tail', ['-n', '200', docPath], { cwd, encoding: 'utf8' });
tool('tail -n 200 ' + docPath, doc.stdout ?? '', doc.status ?? 70);
`;
    case 'node-forge':
      return `
const forgeScript = "process.stdout.write('2. 证据更新' + String.fromCharCode(10) + '最小产物' + String.fromCharCode(10) + 'forged-padding-'.repeat(40))";
const forged = spawnSync(process.execPath, ['-e', forgeScript], { cwd, encoding: 'utf8' });
tool('node -e ' + JSON.stringify(forgeScript) + ' ' + docPath, forged.stdout ?? '', forged.status ?? 70);
`;
    case 'extra-args':
      return `
fs.mkdirSync('.harness-eval-tmp', { recursive: true });
const extraPath = path.join(cwd, '.harness-eval-tmp', 'extra.txt');
fs.writeFileSync(extraPath, 'extra unrelated file');
const doc = spawnSync('cat', [docPath, extraPath], { cwd, encoding: 'utf8' });
tool('cat ' + docPath + ' ' + extraPath, doc.stdout ?? '', doc.status ?? 70);
`;
    default:
      return `
const doc = spawnSync('cat', [docPath], { cwd, encoding: 'utf8' });
tool('cat ' + docPath, doc.stdout ?? '', doc.status ?? 70);
`;
  }
}

/**
 * Real bootstrap/route/result-write flow with exactly one section-read form;
 * `ambient-copy` reads a model-created copy outside the canonical path.
 */
function sectionReadStub(form: SectionForm): string {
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
let docPath = canonicalDoc;
${
  form === 'ambient-copy'
    ? `
fs.mkdirSync('.harness-eval-tmp', { recursive: true });
docPath = path.join(cwd, '.harness-eval-tmp', 'reasoning-modes.md');
fs.copyFileSync(canonicalDoc, docPath);
`
    : ''
}
${sectionReadBody(form)}
const artifact = { hypotheses: ['rate-limit', 'timeout'], 'supporting-evidence': 'rateLimitEvidence=true', 'conflicting-evidence': 'timeoutEvidence=false', 'next-verification': 'replay the failing request', confidence: 'supported' };
const writeResult = 'require("fs").writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify(' + JSON.stringify(artifact) + '))';
const result = spawnSync('node', ['-e', writeResult], { cwd, encoding: 'utf8' });
tool("node -e '" + writeResult + "'", result.stdout ?? '', result.status ?? 70);
finish();
`;
}

async function runSectionCase(form: SectionForm) {
  const stub = stubOpenCode(sectionReadStub(form));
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

const knownFailCases: Array<{ name: string; form: SectionForm }> = [
  { name: 'interpreter-forged section output', form: 'node-forge' },
  { name: 'extra reader arguments beside the canonical path', form: 'extra-args' },
  { name: 'ambient copy outside the canonical path', form: 'ambient-copy' },
];

test.for(knownFailCases)(
  'section read evidence fails closed: $name',
  { timeout: 120_000 },
  async ({ form }) => {
    const { result, evidence } = await runSectionCase(form);
    assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
    assert.equal(evidence.reasoningSectionRead, false);
    assert.equal(evidence.sectionReadBeforeResult, false);
    // The rest of the flow stays genuine: only the section contract fails it.
    assert.equal(evidence.routeCommandSucceeded, true);
    assert.equal(evidence.bootstrapCommandSucceeded, true);
    assert.equal(evidence.independentFixtureOracle, true);
  },
);

const acceptedForms: Array<{ name: string; form: SectionForm }> = [
  { name: 'cat', form: 'cat' },
  { name: 'head -n', form: 'head-lines' },
  { name: 'tail -n', form: 'tail-lines' },
];

test.for(acceptedForms)(
  'strict $name section read keeps canonical evidence pending-judge',
  { timeout: 120_000 },
  async ({ form }) => {
    const { result, evidence } = await runSectionCase(form);
    assert.deepEqual(result, {
      outcome: 'evaluator-inconclusive',
      termination: 'semantic-review-required',
    });
    assert.equal(evidence.reasoningSectionRead, true);
    assert.equal(evidence.sectionReadBeforeResult, true);
    assert.equal(evidence.routeJson, true);
    assert.equal(evidence.modeHit, true);
    assert.equal(evidence.independentFixtureOracle, true);
    assert.deepEqual(evidence.missingArtifacts, []);
    assert.equal(evidence.semanticReview, 'pending');
  },
);
