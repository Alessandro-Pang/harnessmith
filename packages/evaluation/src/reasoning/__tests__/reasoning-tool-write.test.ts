/**
 * P1-3: a legitimate native OpenCode write/edit or Codex apply_patch/patch write
 * of reasoning-result.json must be provable through the evaluator parent's
 * before/after attestation (`toolWrite`), bound to the tool position and the
 * final bytes, with the digest chain closed. Guest text never proves a write;
 * forged bindings, no-change rewrites, and unsupported paths fail closed. The
 * inline-eval journal contract stays intact.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'vitest';
import { provenResultWriteIndex } from '../reasoning-result-write.mjs';
import type { ReasoningCommandTrace } from '../reasoning-types.js';
import {
  resultWriteSnapshot,
  syntheticJournalAttestation,
  syntheticResultWriteEnvelope,
  syntheticWrapperAttestations,
} from './result-write-observation-support.js';

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const finalBytes = '{"goal":"restore-sync-sla"}';
const artifactRel = '.harness-eval/reasoning-result.json';
/** A provable read-only inline JSON verification of the artifact (no mutation). */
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

function baseTrace(write: ReasoningCommandTrace[number]): ReasoningCommandTrace {
  return [
    {
      command: "krx bootstrap --project /tmp/f/repo --detail brief --json 'p'",
      exitCode: 0,
      output: '{}',
    },
    {
      command: "krx route --json 'p'",
      exitCode: 0,
      output: '{"reasoningModes":[],"rawQuery":["p"]}',
    },
    {
      command: 'cat /tmp/f/home/.agents/skills/krx-harness/docs/references/reasoning-modes.md',
      exitCode: 0,
      output: 'section',
    },
    write,
  ];
}

function toolWriteEnvelope(
  trace: ReasoningCommandTrace,
  options: {
    initialBytes?: string | null;
    finalBytes?: string | null;
    index?: number;
    bindingSha256?: string;
  } = {},
) {
  const initial = resultWriteSnapshot(options.initialBytes ?? null);
  const final = resultWriteSnapshot(options.finalBytes ?? finalBytes);
  const index = options.index ?? 3;
  const entry = trace[index];
  const binding =
    options.bindingSha256 ??
    (entry?.native
      ? sha256(JSON.stringify([entry.native.tool, entry.native.target, entry.native.path ?? '']))
      : sha256(entry?.command ?? ''));
  return {
    initialArtifact: initial,
    finalArtifact: final,
    records: [],
    wrappers: syntheticWrapperAttestations(),
    journal: syntheticJournalAttestation(),
    toolWrite: { index, bindingSha256: binding, before: initial, after: final },
  };
}

test('a native OpenCode write with a parent attestation proves the write position', () => {
  const trace = baseTrace(nativeWrite);
  assert.equal(provenResultWriteIndex(trace, toolWriteEnvelope(trace)), 3);
});

test('a Codex apply_patch write with a parent attestation proves the write position', () => {
  const trace = baseTrace(patchWrite);
  assert.equal(provenResultWriteIndex(trace, toolWriteEnvelope(trace)), 3);
});

test('a no-change native rewrite carries no transition and never proves a write', () => {
  const trace = baseTrace(nativeWrite);
  const envelope = toolWriteEnvelope(trace, { initialBytes: finalBytes, finalBytes });
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('a forged toolWrite binding digest fails closed', () => {
  const trace = baseTrace(nativeWrite);
  const envelope = toolWriteEnvelope(trace, { bindingSha256: 'a'.repeat(64) });
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('a toolWrite bound to the wrong position fails closed', () => {
  const trace = baseTrace(nativeWrite);
  const envelope = toolWriteEnvelope(trace, { index: 2 });
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('a forged final digest that does not match the attested bytes fails closed', () => {
  const trace = baseTrace(nativeWrite);
  const envelope = toolWriteEnvelope(trace);
  envelope.finalArtifact = { exists: true, sha256: 'e'.repeat(64) };
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('a native write without any attestation never proves a write', () => {
  const trace = baseTrace(nativeWrite);
  const envelope = { ...toolWriteEnvelope(trace), toolWrite: null };
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('a failed native write is not a proven candidate', () => {
  const trace = baseTrace({
    ...nativeWrite,
    native: { ...nativeWrite.native, outcome: 'failed' as const },
  });
  assert.equal(provenResultWriteIndex(trace, toolWriteEnvelope(trace)), -1);
});

test('a native write to a different file is not an artifact write', () => {
  const trace = baseTrace({
    ...nativeWrite,
    native: { ...nativeWrite.native, target: 'README.md' },
  });
  assert.equal(provenResultWriteIndex(trace, toolWriteEnvelope(trace)), -1);
});

test('two successful native artifact writes cannot be attributed and fail closed', () => {
  const trace = [...baseTrace(nativeWrite), { ...nativeWrite }];
  const envelope = toolWriteEnvelope(trace);
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('an inline-eval write still proves through the journal (inline compatibility)', () => {
  const writeCommand = `node -e 'require("fs").writeFileSync("${artifactRel}", JSON.stringify(${finalBytes}))'`;
  const trace = baseTrace({ command: writeCommand, exitCode: 0, output: '' });
  const initial = resultWriteSnapshot(null);
  const final = resultWriteSnapshot(finalBytes);
  const envelope = {
    initialArtifact: initial,
    finalArtifact: final,
    records: [
      {
        seq: 1,
        interpreter: 'node',
        scriptSha256: sha256(
          `require("fs").writeFileSync("${artifactRel}", JSON.stringify(${finalBytes}))`,
        ),
        exitCode: 0,
        before: initial,
        after: final,
      },
    ],
    wrappers: syntheticWrapperAttestations(),
    journal: syntheticJournalAttestation(),
  };
  assert.equal(provenResultWriteIndex(trace, envelope), 3);
});

test('an unrecognized cp mutation still invalidates a native attestation', () => {
  const trace = [
    ...baseTrace(nativeWrite),
    { command: `cp prewritten.json ${artifactRel}`, exitCode: 0, output: '' },
  ];
  assert.equal(provenResultWriteIndex(trace, toolWriteEnvelope(trace)), -1);
});

/**
 * Ordered tool-write chain: a legitimate read-only inline JSON verification
 * AFTER the native/patch write must not erase the proven write. The digest
 * chain runs initial -> pre-tool inline records -> toolWrite.before, then
 * toolWrite.after -> post-tool inline records -> final, grouped by trace index.
 */
test('a read-only inline verification after a native write keeps the write proven', () => {
  const trace = [...baseTrace(nativeWrite), verifyEntry];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 3 });
  assert.equal(provenResultWriteIndex(trace, envelope), 3);
});

test('a read-only inline verification after an apply_patch write keeps the write proven', () => {
  const trace = [...baseTrace(patchWrite), verifyEntry];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 3 });
  assert.equal(provenResultWriteIndex(trace, envelope), 3);
});

test('a read-only inline verification before a native write keeps the write proven', () => {
  const trace = [...baseTrace(nativeWrite).slice(0, 3), verifyEntry, nativeWrite];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 4 });
  assert.equal(provenResultWriteIndex(trace, envelope), 4);
});

test('read-only inline verifications on both sides of a native write keep the write proven', () => {
  const trace = [...baseTrace(nativeWrite).slice(0, 3), verifyEntry, nativeWrite, verifyEntry];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 4 });
  assert.equal(provenResultWriteIndex(trace, envelope), 4);
});

test('a post-write verification record claiming the pre-write state fails closed (out of order)', () => {
  const trace = [...baseTrace(nativeWrite), verifyEntry];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 3 });
  // The record sits after the tool write but claims the artifact was still absent.
  assert.ok(envelope.records?.[0]);
  envelope.records[0].before = resultWriteSnapshot(null);
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('a pre-write verification record claiming the post-write state fails closed (out of order)', () => {
  const trace = [...baseTrace(nativeWrite).slice(0, 3), verifyEntry, nativeWrite];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 4 });
  assert.ok(envelope.records?.[0]);
  envelope.records[0].before = resultWriteSnapshot(finalBytes);
  envelope.records[0].after = resultWriteSnapshot(finalBytes);
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('a forged toolWrite.after digest that skips the post-write verification fails closed', () => {
  const trace = [...baseTrace(nativeWrite), verifyEntry];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 3 });
  assert.ok(envelope.toolWrite);
  envelope.toolWrite.after = { exists: true, sha256: 'e'.repeat(64) };
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('a toolWrite attestation positioned at an inline record fails closed', () => {
  const trace = [...baseTrace(nativeWrite), verifyEntry];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 3 });
  assert.ok(envelope.toolWrite);
  // The attestation claims the read-only verification position, not the write.
  envelope.toolWrite.index = 4;
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('final bytes changed after the post-write verification fail closed', () => {
  const trace = [...baseTrace(nativeWrite), verifyEntry];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 3 });
  envelope.finalArtifact = resultWriteSnapshot('{"tampered":true}');
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('an unrecognized mutation after the tool write and verification invalidates the attestation', () => {
  const trace = [
    ...baseTrace(nativeWrite),
    verifyEntry,
    { command: `cp prewritten.json ${artifactRel}`, exitCode: 0, output: '' },
  ];
  const envelope = syntheticResultWriteEnvelope(trace, { finalBytes, toolWriteIndex: 3 });
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});
