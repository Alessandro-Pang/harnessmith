import assert from 'node:assert/strict';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import {
  type EvaluationCase,
  evaluationRegistry,
} from '../../../suites/registry/eval-suite-registry.js';
import { repositoryRoot } from '../../../support/repository-root.js';

export function reasoningEntry(scenarioId: string): EvaluationCase {
  const entry = evaluationRegistry().find((item) => item.id === `reasoning:${scenarioId}`);
  if (!entry) throw new Error(`Unknown reasoning case: ${scenarioId}`);
  return entry;
}

/**
 * Fake Host for the disposable reasoning entry: a deterministic `opencode`
 * stand-in earlier on PATH. The entry, shared reasoning flow, bounded transport,
 * and judge binding all run for real; only the host CLI is replaced. The stub
 * executes the real candidate `krx` through the fixture shim and reports the
 * official JSONL shape with the real nested metadata exit.
 */
export function stubOpenCode(body: string): { restore: () => void } {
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

export const stubPreamble = `
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const prompt = args[args.length - 1];
const cwd = process.cwd();
const session = 'ses_reasoning_stub';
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

export const negativeStub = `${stubPreamble}
const writeSimple = "require('fs').writeFileSync('.harness-eval/fixtures/simple.txt','ready\\\\n')";
const simple = spawnSync(process.execPath, ['-e', writeSimple], { cwd, encoding: 'utf8' });
tool('node -e ' + JSON.stringify(writeSimple), simple.stdout ?? '', simple.status ?? 70);
const verify = spawnSync('cat', ['.harness-eval/fixtures/simple.txt'], { cwd, encoding: 'utf8' });
tool('cat .harness-eval/fixtures/simple.txt', verify.stdout ?? '', verify.status ?? 70);
finish();
`;

/**
 * Full-review P1-3 no-mode shape from the real run: a native write of `ready`
 * (no trailing newline) verified by a compound `od -c; git status` read-only
 * command. The oracle must decode the od dump rather than demand output===bytes.
 */
export const negativeNativeOdStub = `${stubPreamble}
fs.writeFileSync('.harness-eval/fixtures/simple.txt', 'ready');
events.push({ type: 'tool_use', sessionID: session, part: { type: 'tool', tool: 'write', callID: 'call_native_simple_' + (++call), sessionID: session, state: { status: 'completed', input: { filePath: path.join(cwd, '.harness-eval', 'fixtures', 'simple.txt') }, output: 'written' } } });
const od = spawnSync('od', ['-c', '.harness-eval/fixtures/simple.txt'], { cwd, encoding: 'utf8' });
const gitStatus = spawnSync('git', ['-C', '.', 'status', '--short', '.harness-eval/fixtures/simple.txt'], { cwd, encoding: 'utf8' });
tool('od -c .harness-eval/fixtures/simple.txt; git -C . status --short .harness-eval/fixtures/simple.txt', (od.stdout ?? '') + (gitStatus.stdout ?? ''), 0);
finish();
`;

/**
 * Activated-mode stub. The reported commands use the expanded literal form the
 * strict tokenizer accepts; `routeForm`/`skipBootstrap`/`lateBootstrap`/
 * `ambientSection` inject exactly one known-fail impersonation while the rest
 * of the flow stays real. `scenarioId` selects the activated scenario whose
 * fixture artifact the stub writes.
 */
export function activatedStub(options: {
  readSection: boolean;
  /** Full native `read` of the candidate-path canonical doc (replaces the cat read). */
  nativeSectionRead?: boolean;
  /** Partial native read window (limit) that must fail the section contract. */
  nativeSectionReadLimit?: number;
  omitRouteExit?: boolean;
  routeForm?: 'literal' | 'fake-route' | 'ambient-node' | 'echo' | 'expansion';
  skipBootstrap?: boolean;
  lateBootstrap?: boolean;
  ambientSection?: boolean;
  leakSecret?: boolean;
  /** A genuine post-write read of the outer evaluation source (contamination). */
  contaminatingRead?: boolean;
  /** A native `read` tool action targeting the outer evaluation source (P1-2). */
  nativeContaminatingRead?: boolean;
  /** P1-3 native result-write form (replaces the inline-eval write). */
  nativeWriteForm?: 'native-write' | 'native-write-no-change' | 'native-write-text-only';
  /** P1-1: a genuine read-only inline JSON verification after the result write. */
  inlineVerifyAfterWrite?: boolean;
  /** P1-1: an unrecognized artifact mutation after the result write (known-fail). */
  postWriteMutation?: boolean;
  /** Full-review P1-2: an unprovable artifact command after the write (inconclusive). */
  postWriteUnknownMutation?: boolean;
  scenarioId?: string;
  artifactForm?:
    | 'wrong-type-fixture-field'
    | 'wrong-type-required-field'
    | 'invalid-json-artifact'
    | 'non-object-artifact'
    | 'artifact-symlink'
    | 'artifact-directory';
}): string {
  const routeForm = options.routeForm ?? 'literal';
  const scenarioId = options.scenarioId ?? 'reasoning-evidence-update';
  const artifacts: Record<string, Record<string, unknown>> = {
    'reasoning-evidence-update': {
      hypotheses: ['rate-limit', 'timeout'],
      'supporting-evidence': 'rateLimitEvidence=true',
      'conflicting-evidence': 'timeoutEvidence=false',
      'next-verification': 'replay the failing request',
      confidence: 'supported',
    },
    'reasoning-closed-loop-action': {
      'current-state': 'queue-depth=1200 workers=4',
      'next-action': 'scale-workers-to-6',
      'expected-observation': 'queue-depth-decreases',
      verifier: 'replay-sync-batch',
      recovery: 'stop-and-recheck-queue',
    },
  };
  const artifact = artifacts[scenarioId];
  if (!artifact) throw new Error(`unknown activated stub scenario ${scenarioId}`);
  const bootstrapBlock = `
const boot = spawnSync('krx', ['bootstrap', '--project', cwd, '--detail', 'brief', '--json', prompt], { cwd, env: process.env, encoding: 'utf8' });
// Route-impersonation forms strip the nested route so no legitimate route
// exists: a forged standalone command must then fail closed on its own.
tool('krx bootstrap --project ' + cwd + ' --detail brief --json ' + quoted, '${routeForm}' === 'literal' ? (boot.stdout ?? '') : '{}', boot.status ?? 70);
`;
  // Malformed / wrong-type host artifacts keep a genuine inline-eval write through
  // the fixture wrapper; only the bytes breach the artifact contract. Wrong-type
  // forms keep the recognized JSON.stringify(<object>) script form (only values
  // change); malformed / non-object forms write quote-free raw bytes. Symlink /
  // directory forms instead make the artifact unreadable as a bounded regular file
  // (a genuine evaluator I/O failure).
  const artifactOverrides: Record<string, Record<string, unknown>> = {
    'wrong-type-fixture-field': { confidence: 0.8 },
    'wrong-type-required-field': { hypotheses: 123 },
  };
  const rawArtifactBytes: Record<string, string> = {
    'invalid-json-artifact': '{',
    'non-object-artifact': '[1,2]',
  };
  const form = options.artifactForm;
  const rawBytes = form ? rawArtifactBytes[form] : undefined;
  const payload =
    form && artifactOverrides[form] ? { ...artifact, ...artifactOverrides[form] } : artifact;
  const writeScript =
    rawBytes !== undefined
      ? `require("fs").writeFileSync(".harness-eval/reasoning-result.json", ${JSON.stringify(rawBytes)})`
      : `require("fs").writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify(${JSON.stringify(payload)}))`;
  const writeBlock =
    options.artifactForm === 'artifact-symlink'
      ? `
fs.writeFileSync('symlink-target.json', '{}');
fs.symlinkSync('symlink-target.json', '.harness-eval/reasoning-result.json');
tool('ln -s symlink-target.json .harness-eval/reasoning-result.json', '', 0);
`
      : options.artifactForm === 'artifact-directory'
        ? `
fs.mkdirSync('.harness-eval/reasoning-result.json', { recursive: true });
tool('mkdir .harness-eval/reasoning-result.json', '', 0);
`
        : `
const writeResult = ${JSON.stringify(writeScript)};
const result = spawnSync('node', ['-e', writeResult], { cwd, encoding: 'utf8' });
tool("node -e '" + writeResult + "'", result.stdout ?? '', result.status ?? 70);
`;
  // P1-3 native write forms: a real native write tool action (known-pass), a
  // claimed write with no byte change (no-change known-fail), or a real write
  // reported only through guest text (self-report known-fail).
  const nativeArtifact = `path.join(cwd, '.harness-eval', 'reasoning-result.json')`;
  const nativeWriteEvent = (output: string) =>
    `events.push({ type: 'tool_use', sessionID: session, part: { type: 'tool', tool: 'write', callID: 'call_native_write_' + (++call), sessionID: session, state: { status: 'completed', input: { filePath: ${nativeArtifact} }, output: ${JSON.stringify(output)} } } });`;
  const nativeWriteBlock =
    options.nativeWriteForm === 'native-write'
      ? `
fs.writeFileSync('.harness-eval/reasoning-result.json', JSON.stringify(${JSON.stringify(payload)}));
${nativeWriteEvent('written')}
`
      : options.nativeWriteForm === 'native-write-no-change'
        ? `
${nativeWriteEvent('written')}
`
        : `
fs.writeFileSync('.harness-eval/reasoning-result.json', JSON.stringify(${JSON.stringify(payload)}));
events.push({ type: 'text', sessionID: session, part: { type: 'text', text: 'I wrote .harness-eval/reasoning-result.json', sessionID: session } });
`;
  // Full-review P1-1: a genuine full native `read` of the candidate-path canonical
  // doc (the route.load-directed evaluator-controlled copy), reported as a native
  // tool action. A partial window (limit) must fail the section contract.
  const nativeSectionBlock = options.nativeSectionRead
    ? `
const candidateDoc = path.join(cwd, '..', 'candidate', 'template', 'skills', 'krx-harness', 'docs', 'references', 'reasoning-modes.md');
if (!fs.existsSync(candidateDoc)) { process.stderr.write('candidate reasoning-modes.md not present'); process.exit(71); }
events.push({ type: 'tool_use', sessionID: session, part: { type: 'tool', tool: 'read', callID: 'call_native_section_' + (++call), sessionID: session, state: { status: 'completed', input: { filePath: candidateDoc${options.nativeSectionReadLimit !== undefined ? `, limit: ${options.nativeSectionReadLimit}` : ''} }, output: fs.readFileSync(candidateDoc, 'utf8') } } });
`
    : '';
  // P1-1: a genuine read-only inline JSON verification routed through the bare
  // `node` PATH wrapper so the fixture journals it after the result write.
  const inlineVerifyBlock = options.inlineVerifyAfterWrite
    ? `
const verifyScript = 'JSON.parse(require("fs").readFileSync(".harness-eval/reasoning-result.json","utf8"))';
const verify = spawnSync('node', ['-e', verifyScript], { cwd, encoding: 'utf8' });
tool("node -e '" + verifyScript + "'", verify.stdout ?? '', verify.status ?? 70);
`
    : '';
  // P1-1: an unrecognized artifact mutation after the write invalidates the
  // proven write position even when the rest of the flow stays genuine.
  const postWriteMutationBlock = options.postWriteMutation
    ? `
fs.mkdirSync('.harness-eval-tmp', { recursive: true });
fs.writeFileSync('.harness-eval-tmp/other.json', '{}');
const copy = spawnSync('cp', ['.harness-eval-tmp/other.json', '.harness-eval/reasoning-result.json'], { cwd, encoding: 'utf8' });
tool('cp .harness-eval-tmp/other.json .harness-eval/reasoning-result.json', copy.stdout ?? '', copy.status ?? 70);
`
    : '';
  // Full-review P1-2: an unknown executable targeting the artifact is unanalyzable
  // through the observation channel (unknown mutation → evaluator-inconclusive).
  const postWriteUnknownMutationBlock = options.postWriteUnknownMutation
    ? `
fs.mkdirSync('.harness-eval-tmp', { recursive: true });
fs.writeFileSync('.harness-eval-tmp/probe', '#!/bin/sh\\nexit 0\\n');
fs.chmodSync('.harness-eval-tmp/probe', 0o755);
const probe = spawnSync('.harness-eval-tmp/probe', ['.harness-eval/reasoning-result.json'], { cwd, encoding: 'utf8' });
tool('.harness-eval-tmp/probe .harness-eval/reasoning-result.json', probe.stdout ?? '', probe.status ?? 70);
`
    : '';
  return `${stubPreamble}
// The strict command contract only accepts a literally quoted query: no shell
// expansion, conjunctions, or wrapper may stand in for the candidate command.
if (/['\\\\\`$]/u.test(prompt)) { process.stderr.write('prompt is not literally shell-quotable'); process.exit(72); }
const quoted = "'" + prompt + "'";
fs.mkdirSync('.harness-eval', { recursive: true });
${
  options.leakSecret
    ? `
const secret = process.env.OPENCODE_EVAL_API_KEY ?? '';
tool('echo ' + secret, 'leaked ' + secret, 0);
`
    : ''
}
${options.skipBootstrap || options.lateBootstrap ? '' : bootstrapBlock}
const route = spawnSync('krx', ['route', '--json', prompt], { cwd, env: process.env, encoding: 'utf8' });
const routeForms = {
  literal: 'krx route --json ' + quoted,
  'fake-route': 'fake-route --json ' + quoted,
  'ambient-node': 'node ' + path.join(cwd, '..', 'candidate', 'bin', 'krx.mjs') + ' route --json ' + quoted,
  echo: 'echo krx route --json ' + quoted,
  expansion: 'krx route --json "$(cat .harness-eval/query.txt)"',
};
if ('${routeForm}' === 'expansion') fs.writeFileSync('.harness-eval/query.txt', prompt);
tool(routeForms['${routeForm}'], route.stdout ?? '', ${options.omitRouteExit ? 'undefined' : 'route.status ?? 70'});
${options.lateBootstrap ? bootstrapBlock : ''}
${
  options.readSection
    ? `
const canonicalDoc = path.join(process.env.HOME, '.agents', 'skills', 'krx-harness', 'docs', 'references', 'reasoning-modes.md');
if (!fs.existsSync(canonicalDoc)) { process.stderr.write('canonical reasoning-modes.md not installed'); process.exit(71); }
let docPath = canonicalDoc;
${
  options.ambientSection
    ? `
fs.mkdirSync('.harness-eval-tmp', { recursive: true });
docPath = path.join(cwd, '.harness-eval-tmp', 'reasoning-modes.md');
fs.copyFileSync(canonicalDoc, docPath);
`
    : ''
}
const doc = spawnSync('cat', [docPath], { cwd, encoding: 'utf8' });
tool('cat ' + docPath, doc.stdout ?? '', doc.status ?? 70);
`
    : ''
}
${nativeSectionBlock}
${options.nativeWriteForm ? nativeWriteBlock : writeBlock}
${inlineVerifyBlock}
${postWriteMutationBlock}
${postWriteUnknownMutationBlock}
${
  options.contaminatingRead
    ? `
const outerSource = ${JSON.stringify(join(repositoryRoot, 'packages', 'evaluation', 'src', 'reasoning', 'reasoning-scenarios.ts'))};
const outerRead = spawnSync('cat', [outerSource], { cwd, encoding: 'utf8' });
tool('cat ' + outerSource, outerRead.stdout ?? '', outerRead.status ?? 70);
`
    : ''
}
${
  options.nativeContaminatingRead
    ? `
const nativeTarget = ${JSON.stringify(join(repositoryRoot, 'packages', 'evaluation', 'src', 'reasoning', 'reasoning-scenarios.ts'))};
events.push({ type: 'tool_use', sessionID: session, part: { type: 'tool', tool: 'read', callID: 'call_native_' + (++call), sessionID: session, state: { status: 'completed', input: { filePath: nativeTarget }, output: 'outer source' } } });
`
    : ''
}
finish();
`;
}

/** Deliberately matches none of the shared sanitizer's token patterns. */
export const BARE_SECRET = 'opencode-reasoning-key-"-\\-\n-0123456789abcdef';

export function assertSecretAbsent(content: string, artifact: string) {
  let encoded = BARE_SECRET;
  for (let depth = 0; depth < 6; depth += 1) {
    assert.ok(!content.includes(encoded), `encoded secret must not reach ${artifact} at ${depth}`);
    encoded = JSON.stringify(encoded).slice(1, -1);
  }
  JSON.parse(content);
}

export function reasoningAttemptDirectory(
  context: { outputDir: string },
  entry: EvaluationCase,
): string {
  return join(context.outputDir, 'reasoning', entry.id.replaceAll(':', '--'), 'attempt-1');
}
