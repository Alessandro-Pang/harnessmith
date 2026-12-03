import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { first } from '../../../../__tests__/helpers/harness.js';
import { sha256Text } from '../../storage/canonical-json.js';
import { discoverMemoryCandidates } from '../memory-candidate-discovery.js';
import { captureEnvelopeFor, evaluateCaptureEnvelope } from '../memory-capture-envelope.js';
import { parseCaptureEnvelope } from '../memory-capture-envelope-parse.js';
import {
  resolveCaptureEnvelopePayload,
  resolveStructuredEventPayload,
} from '../memory-capture-payload.js';

function structuredFinding() {
  const [candidate] = discoverMemoryCandidates({
    source: 'tool',
    text: '',
    structured: {
      kind: 'finding',
      conclusion: 'The lock ordering causes the deadlock.',
      rationale: 'Two writers acquire the same locks in opposite order.',
      application: 'Acquire locks in a single canonical order.',
      evidence: ['Reproduced with two concurrent writers.'],
      sourceRefs: ['file:src/locking/memory-lock.ts'],
    },
  });
  assert.ok(candidate);
  return candidate;
}

function payloadFile(value: unknown): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'kyrbis-envelope-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'payload.json');
  writeFileSync(path, JSON.stringify(value));
  return { dir, path };
}

test('envelope round-trips a discovered candidate with continuous digest', () => {
  const candidate = structuredFinding();
  const envelope = captureEnvelopeFor(candidate);
  assert.equal(envelope.version, 1);
  assert.equal(envelope.candidate.sourceDigest, candidate.sourceDigest);
  const parsed = parseCaptureEnvelope(JSON.parse(JSON.stringify(envelope)));
  assert.deepEqual(parsed.candidate, candidate);
  assert.equal(parsed.candidate.sourceDigest, sha256Text(candidate.text));
});

test('envelope parsing fails closed on version, shape, digest and boundary violations', () => {
  const envelope = captureEnvelopeFor(structuredFinding());
  assert.throws(() => parseCaptureEnvelope(null), /JSON object/iu);
  assert.throws(() => parseCaptureEnvelope({ ...envelope, version: 2 }), /version/iu);
  assert.throws(() => parseCaptureEnvelope({ ...envelope, extra: true }), /unknown key: extra/iu);
  assert.throws(
    () =>
      parseCaptureEnvelope({
        ...envelope,
        candidate: { ...envelope.candidate, sourceDigest: 'sha256:forged' },
      }),
    /digest/iu,
  );
  assert.throws(
    () =>
      parseCaptureEnvelope({
        ...envelope,
        candidate: { ...envelope.candidate, kind: 'handoff' },
      }),
    /kind/iu,
  );
  assert.throws(
    () =>
      parseCaptureEnvelope({
        ...envelope,
        candidate: { ...envelope.candidate, extra: 1 },
      }),
    /unknown key: extra/iu,
  );
  // finding/experience envelopes must carry their bounded evidence/refs payload.
  const { details: _details, ...withoutDetails } = envelope.candidate;
  assert.throws(
    () => parseCaptureEnvelope({ ...envelope, candidate: withoutDetails }),
    /details/iu,
  );
  assert.throws(
    () =>
      parseCaptureEnvelope({
        ...envelope,
        candidate: {
          ...envelope.candidate,
          details: { ...envelope.candidate.details, sourceRefs: ['/etc/passwd'] },
        },
      }),
    /source/iu,
  );
});

test('envelope eligibility is derived mechanically, never hand-written', () => {
  const envelope = captureEnvelopeFor(structuredFinding());
  const ready = evaluateCaptureEnvelope(envelope);
  assert.equal(ready.status, 'proposed');
  assert.equal(ready.eligible, true);
  assert.equal(ready.reasonCode, 'typed-create-ready');
  assert.equal(ready.candidateDigest, envelope.candidate.sourceDigest);

  const uninitialized = evaluateCaptureEnvelope(envelope, { rootInitialized: false });
  assert.equal(uninitialized.reasonCode, 'memory-root-uninitialized');
  const duplicate = evaluateCaptureEnvelope(envelope, { existingMatch: 'same' });
  assert.equal(duplicate.reasonCode, 'semantic-duplicate');
  const merge = evaluateCaptureEnvelope(envelope, { existingMatch: 'source-update' });
  assert.equal(merge.eligible, true);
  assert.equal(merge.reasonCode, 'typed-source-update-ready');
  const unauthorized = evaluateCaptureEnvelope(envelope, { authorized: false });
  assert.equal(unauthorized.reasonCode, 'authorization-missing');

  const pem = ['-----BEGIN', 'DSA PRIVATE KEY-----'].join(' ');
  const secretEnvelope = captureEnvelopeFor(
    first(
      discoverMemoryCandidates({
        source: 'tool',
        text: '',
        structured: {
          kind: 'experience',
          conclusion: 'A lesson with a secret trace.',
          evidence: [`trace ${pem}`],
          sourceRefs: ['test:secret-trace'],
        },
      }),
    ),
  );
  assert.equal(evaluateCaptureEnvelope(secretEnvelope).reasonCode, 'secret-detected');
});

test('envelope payload resolver accepts the envelope form and consumes unchanged files', () => {
  const envelope = captureEnvelopeFor(structuredFinding());
  const { path } = payloadFile({ envelope, context: { rootInitialized: false } });
  const resolved = resolveCaptureEnvelopePayload('memory evaluate-capture', {
    payloadFile: path,
    consumePayloadFile: true,
    json: true,
  });
  assert.ok(resolved);
  assert.deepEqual(resolved.envelope, envelope);
  assert.deepEqual(resolved.context, { rootInitialized: false });
  assert.equal(resolved.json, true);
  assert.ok(resolved.consume);
  resolved.consume();
  assert.equal(existsSync(path), false);

  // A changed file is never consumed.
  const changed = payloadFile({ envelope });
  const guarded = resolveCaptureEnvelopePayload('memory evaluate-capture', {
    payloadFile: changed.path,
    consumePayloadFile: true,
  });
  assert.ok(guarded);
  const guardedConsume = guarded.consume;
  assert.ok(guardedConsume);
  writeFileSync(changed.path, JSON.stringify({ envelope, context: { authorized: false } }));
  assert.throws(() => guardedConsume(), /changed before consumption/iu);
  assert.ok(existsSync(changed.path));
});

test('envelope payload resolver leaves flat payloads to the existing schema', () => {
  const flat = payloadFile({ evaluation: 'complete', candidateKind: 'finding' });
  assert.equal(
    resolveCaptureEnvelopePayload('memory evaluate-capture', { payloadFile: flat.path }),
    undefined,
  );
  const unknown = payloadFile({ envelope: captureEnvelopeFor(structuredFinding()), bogus: 1 });
  assert.throws(
    () => resolveCaptureEnvelopePayload('memory evaluate-capture', { payloadFile: unknown.path }),
    /unknown key: bogus; allowed keys: envelope, context/iu,
  );
  const badContext = payloadFile({
    envelope: captureEnvelopeFor(structuredFinding()),
    context: { existingMatch: 'bogus' },
  });
  assert.throws(
    () =>
      resolveCaptureEnvelopePayload('memory evaluate-capture', { payloadFile: badContext.path }),
    /existingMatch/iu,
  );
});

test('structured event resolver validates bounded facts and consumes unchanged files', () => {
  const event = {
    source: 'tool',
    text: '',
    structured: {
      kind: 'experience',
      conclusion: 'Retry without re-reading the baseline repeats the failure.',
      evidence: ['Observed in the recovery test.'],
      sourceRefs: ['test:memory-storage-write'],
    },
  };
  const { path } = payloadFile(event);
  const resolved = resolveStructuredEventPayload('memory discover-candidates', {
    payloadFile: path,
    consumePayloadFile: true,
  });
  assert.ok(resolved);
  assert.deepEqual(resolved.event, event);
  resolved.consume?.();
  assert.equal(existsSync(path), false);

  const flat = payloadFile({ source: 'chat', text: '以后都用中文回答' });
  assert.equal(
    resolveStructuredEventPayload('memory discover-candidates', { payloadFile: flat.path }),
    undefined,
  );
  const malformed = payloadFile({
    source: 'tool',
    text: '',
    structured: { kind: 'finding', conclusion: 'x', evidence: 'not-an-array', sourceRefs: ['t:1'] },
  });
  assert.throws(
    () =>
      resolveStructuredEventPayload('memory discover-candidates', { payloadFile: malformed.path }),
    /evidence/iu,
  );
  const oversized = payloadFile({
    source: 'tool',
    text: '',
    structured: {
      kind: 'finding',
      conclusion: 'x',
      evidence: ['x'.repeat(501)],
      sourceRefs: ['t:1'],
    },
  });
  assert.throws(
    () =>
      resolveStructuredEventPayload('memory discover-candidates', { payloadFile: oversized.path }),
    /evidence/iu,
  );
});
