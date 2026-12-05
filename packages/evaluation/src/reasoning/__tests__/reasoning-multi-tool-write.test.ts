/**
 * Full-review P1-2: ordered multiple toolWrite attestations (native write + edit).
 * Each candidate is bound to its exact trace position and binding digest; the
 * digest chain closes initial → write.before / write.after → (records) →
 * edit.before / edit.after → final through the journaled verification anchors.
 * Multiple candidates with a single (or mismatched) attestation fail closed — no
 * guessing. The first real write is the proven result-write position.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../__tests__/run-fixture.js';
import { provenResultWriteIndex, reasoningToolWriteCandidate } from '../reasoning-result-write.mjs';
import type { ReasoningCommandTrace } from '../reasoning-types.js';
import {
  collectResultWriteObservation,
  createResultWriteObservationChannel,
} from '../reasoning-write-observation.js';
import {
  resultWriteSnapshot,
  syntheticJournalAttestation,
  syntheticWrapperAttestations,
} from './result-write-observation-support.js';

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const artifactRel = '.harness-eval/reasoning-result.json';
const intermediateBytes = '{"goal":"draft"}';
const finalBytes = '{"goal":"restore-sync-sla"}';
const verifyCommand = `node -e 'JSON.parse(require("fs").readFileSync("${artifactRel}","utf8"))'`;
const verifyEntry = { command: verifyCommand, exitCode: 0, output: '' };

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

function binding(entry: ReasoningCommandTrace[number]): string {
  const candidate = reasoningToolWriteCandidate(entry);
  assert.ok(candidate);
  return candidate.bindingSha256;
}

/** write → verify(record) → edit → verify(record), chain anchored by the records. */
function writeEditTrace(): ReasoningCommandTrace {
  return [nativeWrite, verifyEntry, nativeEdit, verifyEntry];
}

function entryAt<T>(entries: readonly T[], index: number): T {
  const entry = entries[index];
  assert.ok(entry !== undefined);
  return entry;
}

function writeEditEnvelope(_trace: ReasoningCommandTrace) {
  const initial = resultWriteSnapshot(null);
  const intermediate = resultWriteSnapshot(intermediateBytes);
  const final = resultWriteSnapshot(finalBytes);
  const scriptSha256 = sha256(`JSON.parse(require("fs").readFileSync("${artifactRel}","utf8"))`);
  return {
    initialArtifact: initial,
    finalArtifact: final,
    records: [
      {
        seq: 1,
        interpreter: 'node',
        scriptSha256,
        exitCode: 0,
        before: intermediate,
        after: intermediate,
      },
      { seq: 2, interpreter: 'node', scriptSha256, exitCode: 0, before: final, after: final },
    ],
    wrappers: syntheticWrapperAttestations(),
    journal: syntheticJournalAttestation(),
    toolWrites: [
      { index: 0, bindingSha256: binding(nativeWrite), before: initial, after: intermediate },
      { index: 2, bindingSha256: binding(nativeEdit), before: intermediate, after: final },
    ],
  };
}

test('ordered write+edit attestations prove the first write position', () => {
  const trace = writeEditTrace();
  assert.equal(provenResultWriteIndex(trace, writeEditEnvelope(trace)), 0);
});

test('two candidates with only a single attestation fail closed (no guessing)', () => {
  const trace = writeEditTrace();
  const envelope = writeEditEnvelope(trace);
  envelope.toolWrites = [entryAt(envelope.toolWrites, 0)];
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('attestations bound to the wrong positions fail closed', () => {
  const trace = writeEditTrace();
  const envelope = writeEditEnvelope(trace);
  entryAt(envelope.toolWrites, 1).index = 3;
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('a forged intermediate digest that breaks the chain fails closed', () => {
  const trace = writeEditTrace();
  const envelope = writeEditEnvelope(trace);
  entryAt(envelope.toolWrites, 0).after = resultWriteSnapshot('{"tampered":true}');
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('a mismatched binding digest on the edit fails closed', () => {
  const trace = writeEditTrace();
  const envelope = writeEditEnvelope(trace);
  entryAt(envelope.toolWrites, 1).bindingSha256 = 'a'.repeat(64);
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('out-of-order attestations fail closed', () => {
  const trace = writeEditTrace();
  const envelope = writeEditEnvelope(trace);
  envelope.toolWrites = [entryAt(envelope.toolWrites, 1), entryAt(envelope.toolWrites, 0)];
  assert.equal(provenResultWriteIndex(trace, envelope), -1);
});

test('a no-change edit (identical bytes) still proves the first real write', () => {
  const trace = writeEditTrace();
  const envelope = writeEditEnvelope(trace);
  // The edit rewrites identical bytes; the write already established the artifact.
  entryAt(envelope.toolWrites, 1).before = resultWriteSnapshot(intermediateBytes);
  entryAt(envelope.toolWrites, 1).after = resultWriteSnapshot(intermediateBytes);
  entryAt(envelope.records, 1).before = resultWriteSnapshot(intermediateBytes);
  entryAt(envelope.records, 1).after = resultWriteSnapshot(intermediateBytes);
  envelope.finalArtifact = resultWriteSnapshot(intermediateBytes);
  assert.equal(provenResultWriteIndex(trace, envelope), 0);
});

test('producer→record→scorer: the genuine collector derives ordered write+edit attestations', () => {
  const root = temporaryDirectory();
  const repo = join(root, 'repo');
  const shimDir = join(root, 'shim');
  mkdirSync(join(repo, '.harness-eval'), { recursive: true });
  mkdirSync(shimDir, { recursive: true });
  const trace = writeEditTrace();
  const channel = createResultWriteObservationChannel({ root, repo, shimDir });
  const scriptSha256 = sha256(`JSON.parse(require("fs").readFileSync("${artifactRel}","utf8"))`);
  const intermediate = resultWriteSnapshot(intermediateBytes);
  const final = resultWriteSnapshot(finalBytes);
  // The journaled verifications anchor the intermediate and final states.
  appendFileSync(
    channel.journalPath,
    `${JSON.stringify({ seq: 1, interpreter: 'node', scriptSha256, exitCode: 0, before: intermediate, after: intermediate })}\n`,
  );
  appendFileSync(
    channel.journalPath,
    `${JSON.stringify({ seq: 2, interpreter: 'node', scriptSha256, exitCode: 0, before: final, after: final })}\n`,
  );
  writeFileSync(join(repo, artifactRel), finalBytes);
  const envelope = collectResultWriteObservation(channel, trace);
  assert.ok(envelope.toolWrites);
  assert.equal(envelope.toolWrites.length, 2);
  assert.equal(entryAt(envelope.toolWrites, 0).index, 0);
  assert.equal(entryAt(envelope.toolWrites, 1).index, 2);
  assert.deepEqual(entryAt(envelope.toolWrites, 0).before, resultWriteSnapshot(null));
  assert.deepEqual(entryAt(envelope.toolWrites, 0).after, intermediate);
  assert.deepEqual(entryAt(envelope.toolWrites, 1).before, intermediate);
  assert.deepEqual(entryAt(envelope.toolWrites, 1).after, final);
  assert.equal(provenResultWriteIndex(trace, envelope), 0);
});
