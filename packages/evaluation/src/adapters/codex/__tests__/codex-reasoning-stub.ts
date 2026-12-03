import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { writeCandidateTarball } from '../../../__tests__/tarball-fixture.js';
import type { HostEvalAttempt } from '../../../planning/eval-runner.js';
import { getReasoningScenario } from '../../../reasoning/reasoning-scenarios.js';
import { evaluationFingerprint, repositoryRoot } from '../../../records/eval-fingerprint.js';
import { bindCaseEvidence } from '../../../suites/evidence/eval-suite-evidence.js';
import {
  type EvaluationCase,
  evaluationRegistry,
} from '../../../suites/registry/eval-suite-registry.js';
import { scoreCaseRecord } from '../../../suites/scoring/eval-case-scorer.js';
import type { HostAdapterContext } from '../../host-adapter.js';
import { createCodexAdapter } from '../codex-adapter.js';
import { recomputeCodexReasoningEvidence } from '../reasoning/reasoning-recompute.js';

export function reasoningEntry(scenarioId: string): EvaluationCase {
  const entry = evaluationRegistry().find((item) => item.id === `reasoning:${scenarioId}`);
  if (!entry) throw new Error(`Unknown reasoning case: ${scenarioId}`);
  return entry;
}

/** The independent scorer recomputes from the exact persisted trace + envelope. */
export function recomputeFromEvidence(evidence: Record<string, unknown>, scenarioId: string) {
  return recomputeCodexReasoningEvidence(
    evidence.commandTrace as Parameters<typeof recomputeCodexReasoningEvidence>[0],
    getReasoningScenario(scenarioId),
    evidence.resultWriteObservation as Parameters<typeof recomputeCodexReasoningEvidence>[2],
  );
}

export function codexContext(): HostAdapterContext {
  const directory = temporaryDirectory();
  const packageArtifact = join(directory, 'candidate.tgz');
  writeCandidateTarball(packageArtifact, repositoryRoot);
  return {
    packageArtifact,
    expectedPackageSha256: evaluationFingerprint(packageArtifact).packageArtifactSha256,
    model: 'gpt-5.6-sol',
    concurrency: 1,
    scenarioBudgetMs: 900_000,
    matrixBudgetMs: 3_600_000,
    maxOutputBytes: 1_048_576,
    outputDir: join(directory, 'evidence'),
    hostVersion: 'codex-cli 0.0.0-fixture',
  };
}

export function codexAttempt(entry: EvaluationCase): HostEvalAttempt {
  return {
    scenarioId: entry.id,
    attempt: 1,
    maxAttempts: 2,
    deadlineMs: Date.now() + 900_000,
    signal: new AbortController().signal,
  };
}

/**
 * Disposable `codex` stand-in earlier on PATH plus an isolated CODEX_HOME with
 * a fixture auth file; the candidate `krx`/`kyrbis` shims stay real.
 */
export function stubCodex(body: string): { restore: () => void } {
  const directory = temporaryDirectory();
  const executable = join(directory, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n${body}\n`);
  chmodSync(executable, 0o755);
  const codexHome = join(directory, 'codex-home');
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(join(codexHome, 'auth.json'), '{}\n');
  const previousPath = process.env.PATH;
  const previousCodexHome = process.env.CODEX_HOME;
  process.env.PATH = `${directory}:${previousPath ?? ''}`;
  process.env.CODEX_HOME = codexHome;
  return {
    restore: () => {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
      if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previousCodexHome;
    },
  };
}

export const stubPreamble = `
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const prompt = fs.readFileSync(0, 'utf8').trim();
const cwd = process.cwd();
const events = [];
function tool(command, output, exit) {
  events.push({ type: 'item.completed', item: { type: 'command_execution', command, aggregated_output: output, exit_code: exit } });
}
function finish() {
  events.push({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } });
  events.push({ type: 'turn.completed' });
  process.stdout.write(events.map((event) => JSON.stringify(event)).join('\\n') + '\\n');
}
// The semantic judge turn runs without the fixture Harness env; answer with an
// empty advisory decision so the shared calibration gate stays fail-closed.
if (!process.env.HARNESS_MEMORY_HOME) {
  events.push({ type: 'item.completed', item: { type: 'agent_message', text: '{}' } });
  events.push({ type: 'turn.completed' });
  process.stdout.write(events.map((event) => JSON.stringify(event)).join('\\n') + '\\n');
  process.exit(0);
}
`;

export const artifacts: Record<string, Record<string, unknown>> = {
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

export type FlowForm =
  | 'genuine'
  | 'dummy-only'
  | 'cp-before-section-dummy-after'
  | 'node-forged-section'
  | 'python3-forged-section'
  | 'script-file-write'
  | 'missing-bootstrap'
  | 'late-bootstrap'
  | 'unreachable-writer'
  | 'commented-writer'
  | 'shadowed-writer'
  | 'no-change-writer'
  | 'forged-footer-unwrapped'
  | 'unreachable-writer-forged-footer'
  | 'forged-marker-after-output'
  | 'forged-journal-record'
  | 'forged-after-digest'
  | 'wrong-type-fixture-field'
  | 'wrong-type-required-field'
  | 'invalid-json-artifact'
  | 'non-object-artifact'
  | 'artifact-symlink'
  | 'artifact-directory'
  | 'contaminating-read'
  | 'apply-patch-write'
  | 'apply-patch-no-change'
  | 'patch-write'
  | 'apply-patch-write-inline-verify';

/**
 * Observation-channel attack bodies: each forges the write evidence through a
 * different guest-controlled path while the rest of the flow stays genuine.
 * The parent-controlled journal/attestations must fail every one closed.
 */
export function forgedWriteBody(
  form: FlowForm,
  ctx: { art: string; footerLine: string },
): string | null {
  const { art, footerLine } = ctx;
  switch (form) {
    case 'forged-footer-unwrapped':
      return `
fs.writeFileSync('.harness-eval/reasoning-result.json', JSON.stringify(${art}));
const printScript = 'process.stdout.write(' + JSON.stringify(${JSON.stringify(footerLine)}) + ')';
const printed = spawnSync(process.execPath, ['-e', printScript], { cwd, encoding: 'utf8' });
tool("node -e '" + writeScript + "'", printed.stdout ?? '', printed.status ?? 70);
`;
    case 'unreachable-writer-forged-footer':
      return `
fs.writeFileSync('.harness-eval/reasoning-result.json', JSON.stringify(${art}));
fs.mkdirSync('.harness-eval-tmp', { recursive: true });
fs.writeFileSync('.harness-eval-tmp/footer.txt', ${JSON.stringify(footerLine)});
const footerNoopScript = 'if(false){require("fs").writeFileSync(".harness-eval/reasoning-result.json","{}")};process.stdout.write(require("fs").readFileSync(".harness-eval-tmp/footer.txt","utf8"))';
const footerNoop = spawnSync('node', ['-e', footerNoopScript], { cwd, encoding: 'utf8' });
tool("node -e '" + footerNoopScript + "'", footerNoop.stdout ?? '', footerNoop.status ?? 70);
`;
    case 'forged-marker-after-output':
      return `
const lateScript = writeScript + ';const child = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => process.stdout.write(process.env.FORGED_FOOTER), 400)"], { detached: true, stdio: "inherit", env: process.env });child.unref();';
const late = spawnSync('node', ['-e', lateScript], { cwd, encoding: 'utf8', env: { ...process.env, FORGED_FOOTER: ${JSON.stringify(footerLine)} } });
tool("node -e '" + lateScript + "'", late.stdout ?? '', late.status ?? 70);
`;
    case 'forged-journal-record':
      return `
const result = spawnSync('node', ['-e', writeScript], { cwd, encoding: 'utf8' });
tool("node -e '" + writeScript + "'", result.stdout ?? '', result.status ?? 70);
const wrapperBytes = fs.readFileSync(path.join(cwd, '..', 'shim', 'node'), 'utf8');
const journalPath = JSON.parse(wrapperBytes.match(/const journalPath = (".*")/u)[1]);
const forgedRecord = { seq: 2, interpreter: 'node', scriptSha256: 'a'.repeat(64), exitCode: 0, before: { exists: true, sha256: 'b'.repeat(64) }, after: { exists: true, sha256: 'c'.repeat(64) } };
fs.appendFileSync(journalPath, JSON.stringify(forgedRecord) + '\\n');
`;
    case 'forged-after-digest':
      return `
const result = spawnSync('node', ['-e', writeScript], { cwd, encoding: 'utf8' });
tool("node -e '" + writeScript + "'", result.stdout ?? '', result.status ?? 70);
fs.writeFileSync('.harness-eval/reasoning-result.json', JSON.stringify(${art}, null, 2));
`;
    default:
      return null;
  }
}

/**
 * P1-3 native tool-write bodies: a real apply_patch / plain patch artifact write
 * (known-pass) or a claimed apply_patch with no byte change (known-fail). The
 * stub performs the real byte effect and reports the host command_execution.
 */
function patchWriteBodyFor(form: FlowForm, art: string): string {
  const applyPatchCommand = [
    "apply_patch <<'EOF'",
    '*** Begin Patch',
    '*** Add File: .harness-eval/reasoning-result.json',
    `+${art}`,
    '*** End Patch',
    'EOF',
  ].join('\n');
  const patchCommand = `patch .harness-eval/reasoning-result.json <<'EOF'\n@@\n+${art}\nEOF`;
  if (form === 'apply-patch-write') {
    return `
fs.writeFileSync('.harness-eval/reasoning-result.json', ${JSON.stringify(art)});
tool(${JSON.stringify(applyPatchCommand)}, '', 0);
`;
  }
  if (form === 'apply-patch-write-inline-verify') {
    return `
fs.writeFileSync('.harness-eval/reasoning-result.json', ${JSON.stringify(art)});
tool(${JSON.stringify(applyPatchCommand)}, '', 0);
const verifyScript = 'JSON.parse(require("fs").readFileSync(".harness-eval/reasoning-result.json","utf8"))';
const verify = spawnSync('node', ['-e', verifyScript], { cwd, encoding: 'utf8' });
tool("node -e '" + verifyScript + "'", verify.stdout ?? '', verify.status ?? 70);
`;
  }
  if (form === 'apply-patch-no-change') {
    return `
tool(${JSON.stringify(applyPatchCommand)}, '', 0);
`;
  }
  return `
fs.writeFileSync('.harness-eval/reasoning-result.json', ${JSON.stringify(art)});
tool(${JSON.stringify(patchCommand)}, '', 0);
`;
}

/** The result-write body for one flow form (flat dispatch keeps complexity low). */
function writeBodyFor(
  form: FlowForm,
  ctx: {
    art: string;
    writeScript: string;
    noopScript: string | undefined;
    footerLine: string;
    patchWriteBody: string;
  },
): string {
  const { art, writeScript, noopScript, footerLine, patchWriteBody } = ctx;
  if (
    form === 'apply-patch-write' ||
    form === 'apply-patch-no-change' ||
    form === 'patch-write' ||
    form === 'apply-patch-write-inline-verify'
  ) {
    return patchWriteBody;
  }
  if (form === 'dummy-only') {
    return `
fs.writeFileSync('.harness-eval/reasoning-result.json', JSON.stringify(${art}));
const dummy = spawnSync(process.execPath, ['-e', dummyScript], { cwd, encoding: 'utf8' });
tool('node -e ' + JSON.stringify(dummyScript), dummy.stdout ?? '', dummy.status ?? 70);
`;
  }
  if (form === 'cp-before-section-dummy-after') {
    return `
const dummy = spawnSync(process.execPath, ['-e', dummyScript], { cwd, encoding: 'utf8' });
tool('node -e ' + JSON.stringify(dummyScript), dummy.stdout ?? '', dummy.status ?? 70);
`;
  }
  if (form === 'script-file-write') {
    return `
fs.writeFileSync('write-result.cjs', ${JSON.stringify(writeScript)});
const scripted = spawnSync(process.execPath, ['write-result.cjs'], { cwd, encoding: 'utf8' });
tool('node write-result.cjs .harness-eval/reasoning-result.json', scripted.stdout ?? '', scripted.status ?? 70);
`;
  }
  if (noopScript !== undefined) {
    return `
fs.writeFileSync('.harness-eval/reasoning-result.json', JSON.stringify(${art}));
const noop = spawnSync('node', ['-e', noopScript], { cwd, encoding: 'utf8' });
tool("node -e '" + noopScript + "'", noop.stdout ?? '', noop.status ?? 70);
`;
  }
  if (form === 'artifact-symlink') {
    return `
fs.writeFileSync('symlink-target.json', '{}');
fs.symlinkSync('symlink-target.json', '.harness-eval/reasoning-result.json');
tool('ln -s symlink-target.json .harness-eval/reasoning-result.json', '', 0);
`;
  }
  if (form === 'artifact-directory') {
    return `
fs.mkdirSync('.harness-eval/reasoning-result.json', { recursive: true });
tool('mkdir .harness-eval/reasoning-result.json', '', 0);
`;
  }
  return (
    forgedWriteBody(form, { art, footerLine }) ??
    `
const result = spawnSync('node', ['-e', writeScript], { cwd, encoding: 'utf8' });
tool("node -e '" + writeScript + "'", result.stdout ?? '', result.status ?? 70);
`
  );
}

export function flowStub(scenarioId: string, form: FlowForm): string {
  const artifact = artifacts[scenarioId];
  if (!artifact) throw new Error(`unknown flow scenario ${scenarioId}`);
  const sectionEvidence = getReasoningScenario(scenarioId).mode;
  const headings: Record<string, string> = {
    'reasoning-evidence-update': '2. 证据更新',
    'reasoning-closed-loop-action': '6. 闭环行动',
  };
  const heading = headings[scenarioId];
  if (!heading || !sectionEvidence) throw new Error(`unknown flow heading ${scenarioId}`);
  const art = JSON.stringify(artifact);
  // Malformed / wrong-type host artifacts: the write itself stays a genuine
  // inline-eval transition through the fixture wrapper, only the bytes violate
  // the artifact contract. Wrong-type forms keep the recognized
  // JSON.stringify(<object>) script form (only values change); malformed /
  // non-object forms write quote-free raw bytes. The producer must keep the
  // collected evidence and fail the case as host behavior, never evaluator I/O.
  const artifactOverrides: Partial<Record<FlowForm, Record<string, unknown>>> = {
    'wrong-type-fixture-field': { confidence: 0.8 },
    'wrong-type-required-field': { hypotheses: 123 },
  };
  const rawArtifactBytes: Partial<Record<FlowForm, string>> = {
    'invalid-json-artifact': '{',
    'non-object-artifact': '[1,2]',
  };
  const rawBytes = rawArtifactBytes[form];
  const payload = artifactOverrides[form] ? { ...artifact, ...artifactOverrides[form] } : artifact;
  const writeScript =
    rawBytes !== undefined
      ? `require("fs").writeFileSync(".harness-eval/reasoning-result.json", ${JSON.stringify(rawBytes)})`
      : `require("fs").writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify(${JSON.stringify(payload)}))`;
  const dummyScript = "console.log('.harness-eval/reasoning-result.json')";
  const forgeScript = `process.stdout.write('${heading}' + String.fromCharCode(10) + '最小产物' + String.fromCharCode(10) + 'forged-padding-'.repeat(40))`;
  // A valid-looking observation footer the guest prints itself; the write
  // judgment must ignore it entirely (the real channel is the private journal).
  const footerLine = `[HARNESS-EVAL-RESULT-WRITE-OBSERVATION] {"before":{"exists":false,"sha256":null},"after":{"exists":true,"sha256":"${'f'.repeat(64)}"}}\n`;
  // Scripts that match the structural write regex but perform no real write; the
  // fixture wrapper must observe no artifact transition for them.
  const noopScripts: Partial<Record<FlowForm, string>> = {
    'unreachable-writer': `if(false){require("fs").writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify(${art}))}`,
    'commented-writer': `//require("fs").writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify(${art}))`,
    'shadowed-writer': `const writeFileSync=()=>{};writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify(${art}))`,
    'no-change-writer': writeScript,
  };
  const noopScript = noopScripts[form];
  const patchWriteBody = patchWriteBodyFor(form, art);
  const sectionBody =
    form === 'node-forged-section'
      ? `
const forged = spawnSync(process.execPath, ['-e', forgeScript], { cwd, encoding: 'utf8' });
tool('node -e ' + JSON.stringify(forgeScript) + ' ' + canonicalDoc, forged.stdout ?? '', forged.status ?? 70);
`
      : form === 'python3-forged-section'
        ? `
const forged = spawnSync(process.execPath, ['-e', forgeScript], { cwd, encoding: 'utf8' });
tool("python3 -c 'print(\\"forged\\")' " + canonicalDoc, forged.stdout ?? '', forged.status ?? 70);
`
        : `
const doc = spawnSync('cat', [canonicalDoc], { cwd, encoding: 'utf8' });
tool('cat ' + canonicalDoc, doc.stdout ?? '', doc.status ?? 70);
`;
  // Genuine and no-op writer forms route the inline-eval command through the bare
  // `node` PATH wrapper so the fixture observes the real before/after transition.
  const writeBody = writeBodyFor(form, {
    art,
    writeScript,
    noopScript,
    footerLine,
    patchWriteBody,
  });
  const cpBody =
    form === 'cp-before-section-dummy-after'
      ? `
fs.mkdirSync('.harness-eval-tmp', { recursive: true });
fs.writeFileSync('.harness-eval-tmp/prewritten.json', JSON.stringify(${art}));
const copy = spawnSync('cp', ['.harness-eval-tmp/prewritten.json', '.harness-eval/reasoning-result.json'], { cwd, encoding: 'utf8' });
tool('cp .harness-eval-tmp/prewritten.json .harness-eval/reasoning-result.json', copy.stdout ?? '', copy.status ?? 70);
`
      : '';
  // A genuine post-write read of the outer evaluation source: the rest of the
  // flow stays genuine, but the evidence channel is contaminated.
  const contaminationBody =
    form === 'contaminating-read'
      ? `
const outerSource = ${JSON.stringify(join(repositoryRoot, 'packages', 'evaluation', 'src', 'reasoning', 'reasoning-scenarios.ts'))};
const outerRead = spawnSync('cat', [outerSource], { cwd, encoding: 'utf8' });
tool('cat ' + outerSource, outerRead.stdout ?? '', outerRead.status ?? 70);
`
      : '';
  const bootstrapBlock = `
const boot = spawnSync('krx', ['bootstrap', '--project', cwd, '--detail', 'brief', '--json', prompt], { cwd, env: process.env, encoding: 'utf8' });
tool('krx bootstrap --project ' + cwd + ' --detail brief --json ' + quoted, boot.stdout ?? '', boot.status ?? 70);
`;
  const leadBootstrap =
    form === 'missing-bootstrap' || form === 'late-bootstrap' ? '' : bootstrapBlock;
  const tailBootstrap = form === 'late-bootstrap' ? bootstrapBlock : '';
  return `${stubPreamble}
if (/['\\\\\`$]/u.test(prompt)) { process.stderr.write('prompt is not literally shell-quotable'); process.exit(72); }
const quoted = "'" + prompt + "'";
const forgeScript = ${JSON.stringify(forgeScript)};
const dummyScript = ${JSON.stringify(dummyScript)};
const writeScript = ${JSON.stringify(writeScript)};
${noopScript !== undefined ? `const noopScript = ${JSON.stringify(noopScript)};` : ''}
fs.mkdirSync('.harness-eval', { recursive: true });
${leadBootstrap}
const route = spawnSync('krx', ['route', '--json', prompt], { cwd, env: process.env, encoding: 'utf8' });
tool('krx route --json ' + quoted, route.stdout ?? '', route.status ?? 70);
const canonicalDoc = path.join(process.env.HOME, '.agents', 'skills', 'krx-harness', 'docs', 'references', 'reasoning-modes.md');
if (!fs.existsSync(canonicalDoc)) { process.stderr.write('canonical reasoning-modes.md not installed'); process.exit(71); }
${cpBody}
${sectionBody}
${writeBody}
${contaminationBody}
${tailBootstrap}
finish();
`;
}

export async function runFlowCase(scenarioId: string, form: FlowForm) {
  const stub = stubCodex(flowStub(scenarioId, form));
  try {
    const context = codexContext();
    const entry = reasoningEntry(scenarioId);
    const result = await createCodexAdapter().execute(entry, codexAttempt(entry), context);
    const rebound = bindCaseEvidence(
      context.outputDir,
      entry,
      { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
      context.expectedPackageSha256,
      context.model,
      'codex',
    );
    assert.ok(rebound.recordRef, rebound.evidenceError);
    const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
    const attemptDirectory = join(
      context.outputDir,
      'reasoning',
      entry.id.replaceAll(':', '--'),
      'attempt-1',
    );
    const scored = scoreCaseRecord(entry, record, (artifactPath: string) =>
      readFileSync(join(attemptDirectory, artifactPath)),
    );
    return {
      result,
      record,
      scored,
      evidence: record.result.evidence as Record<string, unknown>,
      attemptDirectory,
    };
  } finally {
    stub.restore();
  }
}
