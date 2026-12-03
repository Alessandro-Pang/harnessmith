import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import {
  capturedIo,
  elementAt,
  first,
  harnessRuntime,
} from '../../../__tests__/helpers/harness.js';
import { storageFixture } from '../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../cli.js';
import { readCaptureEventWindow } from '../../../lib/memory/capture/capture-events.js';
import { discoverMemoryCandidates } from '../../../lib/memory/input/memory-candidate-discovery.js';
import { captureEnvelopeFor } from '../../../lib/memory/input/memory-capture-envelope.js';
import { withStorageTransaction } from '../../../lib/memory/storage/storage-transaction.js';

/**
 * Public CLI contract for the fixed capture path: payload compatibility
 * (legacy events + versioned envelopes), real exit codes for failed
 * candidates, and self-describing help for capture/shared-write.
 */
function payloadPath(value: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'kyrbis-capture-cli-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'payload.json');
  writeFileSync(path, JSON.stringify(value));
  return path;
}

const constraintText = '这个仓库以后所有变更都先跑定向测试';

function structuredEvent(conclusion: string, sourceRefs: string[]) {
  return {
    source: 'tool' as const,
    text: '',
    structured: {
      kind: 'finding' as const,
      conclusion,
      rationale: 'A bounded rationale.',
      application: 'A bounded application.',
      evidence: ['A bounded evidence line.'],
      sourceRefs,
    },
  };
}

function capture(
  fixture: ReturnType<typeof storageFixture>,
  payload: unknown,
  runtime = fixture.runtime,
) {
  const io = capturedIo();
  const exitCode = runCli(
    ['memory', 'capture', fixture.projectRoot, '--payload-file', payloadPath(payload), '--json'],
    { runtime, io },
  );
  return { exitCode, io, result: JSON.parse(elementAt(io.logs, 0)) as Record<string, unknown> };
}

test('legacy events payload keeps working and exits zero on a proposed input', () => {
  const fixture = storageFixture();
  const { exitCode, result } = capture(fixture, {
    events: [{ source: 'chat', text: constraintText }],
  });
  assert.equal(exitCode, 0);
  assert.equal(result.version, 2);
  const candidates = result.candidates as Array<Record<string, unknown>>;
  assert.equal(candidates[0]?.outcome, 'proposed');
  assert.equal(candidates[0]?.reasonCode, 'typed-proposal-recorded');
});

test('envelope payload keeps candidateDigest continuous from discover to capture', () => {
  const fixture = storageFixture();
  const event = structuredEvent('The lock ordering causes the deadlock.', ['file:src/lock.ts']);
  const [discovered] = discoverMemoryCandidates(event);
  assert.ok(discovered?.sourceDigest);

  // discover-candidates emits the same envelope the capture command accepts.
  const discoverIo = capturedIo();
  assert.equal(
    runCli(['memory', 'discover-candidates', '--payload-file', payloadPath(event), '--json'], {
      runtime: fixture.runtime,
      io: discoverIo,
    }),
    0,
  );
  const discovery = JSON.parse(elementAt(discoverIo.logs, 0)) as {
    candidates: Array<{ sourceDigest: string }>;
    envelopes: Array<{ version: number; candidate: { sourceDigest: string } }>;
  };
  assert.equal(discovery.envelopes.length, 1);
  assert.equal(discovery.envelopes[0]?.version, 1);
  assert.equal(discovery.envelopes[0]?.candidate.sourceDigest, discovered.sourceDigest);

  const { exitCode, result } = capture(fixture, { envelopes: discovery.envelopes });
  assert.equal(exitCode, 0);
  const candidates = result.candidates as Array<Record<string, unknown>>;
  assert.equal(candidates[0]?.outcome, 'proposed');
  assert.equal(candidates[0]?.candidateDigest, discovered.sourceDigest);
  const window = readCaptureEventWindow(fixture.runtime.stateRoot);
  const runEvents = window.entries.filter((entry) => entry.runId === result.runId);
  assert.ok(runEvents.length >= 2);
  for (const entry of runEvents) {
    assert.equal(entry.candidateDigest, discovered.sourceDigest);
  }
});

test('failed candidates (secret/authorization/storage) make the real CLI exit non-zero', () => {
  const fixture = storageFixture();
  const pem = ['-----BEGIN', 'DSA PRIVATE KEY-----'].join(' ');
  const secret = capture(fixture, {
    events: [{ source: 'chat', text: `以后都用中文回答 ${pem}` }],
  });
  assert.equal(secret.exitCode, 1);
  assert.equal(
    (secret.result.candidates as Array<Record<string, unknown>>)[0]?.reasonCode,
    'secret-detected',
  );

  const invalidRuntime = {
    ...fixture.runtime,
    identityOverride: undefined,
    hostAdapter: 'invalid',
  } as unknown as typeof fixture.runtime;
  const unauthorized = capture(
    fixture,
    { events: [{ source: 'chat', text: constraintText }] },
    invalidRuntime,
  );
  assert.equal(unauthorized.exitCode, 1);
  assert.equal(
    (unauthorized.result.candidates as Array<Record<string, unknown>>)[0]?.reasonCode,
    'authorization-missing',
  );

  writeFileSync(join(fixture.memoryRoot, 'metadata.sqlite'), 'corrupted bytes');
  const storage = capture(fixture, { events: [{ source: 'chat', text: constraintText }] });
  assert.equal(storage.exitCode, 1);
  const storageCandidate = (storage.result.candidates as Array<Record<string, unknown>>)[0];
  assert.equal(storageCandidate?.outcome, 'failed');
});

test('proposed, skipped and no-candidate runs stay exit zero with explicit results', () => {
  const fixture = storageFixture();
  const first = capture(fixture, { events: [{ source: 'chat', text: constraintText }] });
  assert.equal(first.exitCode, 0);
  const duplicate = capture(fixture, { events: [{ source: 'chat', text: constraintText }] });
  assert.equal(duplicate.exitCode, 0);
  const duplicateCandidate = (duplicate.result.candidates as Array<Record<string, unknown>>)[0];
  assert.equal(duplicateCandidate?.outcome, 'skipped');
  assert.equal(duplicateCandidate?.reasonCode, 'no-new-information');

  const noCandidate = capture(fixture, { events: [{ source: 'chat', text: '这次请用中文回答' }] });
  assert.equal(noCandidate.exitCode, 0);
  assert.deepEqual(noCandidate.result.candidates, []);
  const window = readCaptureEventWindow(fixture.runtime.stateRoot);
  assert.ok(window.entries.some((entry) => entry.reasonCode === 'no-candidate'));

  // Uninitialized project root: high-value candidates stay proposed, exit zero.
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-capture-cli-uninit-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const io = capturedIo();
  const project = join(root, 'checkout');
  const exitCode = runCli(
    [
      'memory',
      'capture',
      project,
      '--payload-file',
      payloadPath({ events: [{ source: 'chat', text: constraintText }] }),
      '--json',
    ],
    { runtime, io },
  );
  assert.equal(exitCode, 0);
  const proposed = JSON.parse(elementAt(io.logs, 0)) as {
    candidates: Array<Record<string, unknown>>;
  };
  assert.equal(proposed.candidates[0]?.outcome, 'proposed');
  assert.equal(proposed.candidates[0]?.reasonCode, 'uninitialized');
});

test('capture payload validation rejects ambiguous, empty and malformed inputs', () => {
  const fixture = storageFixture();
  const envelope = captureEnvelopeFor(
    first(discoverMemoryCandidates(structuredEvent('A conclusion.', ['file:src/a.ts']))),
  );
  const cases: Array<{ payload: unknown; message: RegExp }> = [
    { payload: { events: [], envelopes: [] }, message: /exactly one of events or envelopes/iu },
    { payload: { taskReadOnly: true }, message: /exactly one of events or envelopes/iu },
    {
      payload: { events: [{ source: 'chat', text: 'x' }], envelopes: [envelope] },
      message: /exactly one of events or envelopes/iu,
    },
    { payload: { events: [] }, message: /1-64/iu },
    {
      payload: { events: Array.from({ length: 65 }, () => ({ source: 'chat', text: 'x' })) },
      message: /1-64/iu,
    },
    {
      payload: {
        events: [
          {
            source: 'tool',
            text: '',
            structured: { kind: 'finding', conclusion: 'x', evidence: 'bad', sourceRefs: ['t:1'] },
          },
        ],
      },
      message: /evidence/iu,
    },
    {
      payload: {
        envelopes: [
          { ...envelope, candidate: { ...envelope.candidate, sourceDigest: 'sha256:forged' } },
        ],
      },
      message: /digest/iu,
    },
    {
      payload: { events: [{ source: 'chat', text: 'x' }], bogus: 1 },
      message: /unknown key: bogus/iu,
    },
  ];
  for (const { payload, message } of cases) {
    assert.throws(
      () =>
        runCli(
          [
            'memory',
            'capture',
            fixture.projectRoot,
            '--payload-file',
            payloadPath(payload),
            '--json',
          ],
          { runtime: fixture.runtime, io: capturedIo() },
        ),
      message,
    );
  }
});

test('capture help documents the full payload schema with paste-ready examples', () => {
  const fixture = storageFixture();
  const io = capturedIo();
  runCli(['memory', 'capture', '--help'], { runtime: fixture.runtime, io });
  const help = io.logs.join('\n');
  for (const key of [
    'events',
    'envelopes',
    'structured',
    'conclusion',
    'rationale',
    'application',
    'evidence',
    'sourceRefs',
    'taskReadOnly',
    'origin',
    'authorized',
    'highValue',
  ]) {
    assert.match(help, new RegExp(`\\b${key}\\b`, 'u'));
  }
  assert.match(help, /"chat" \| "tool"/u);
  assert.match(help, /"finding" \| "experience"/u);
  const eventsExample = help.slice(help.indexOf('Example (events):'));
  const json = eventsExample.slice(eventsExample.indexOf('{'), eventsExample.indexOf('\n\n'));
  const parsed = JSON.parse(json) as { events: Array<{ structured: Record<string, unknown> }> };
  assert.ok(Array.isArray(parsed.events));
  assert.equal(parsed.events[0]?.structured.kind, 'finding');
  assert.match(help, /Example \(envelopes\):/u);
});

test('shared-write help documents the full payload schema and the command keeps working', () => {
  const fixture = storageFixture();
  const helpIo = capturedIo();
  runCli(['memory', 'shared-write', '--help'], { runtime: fixture.runtime, io: helpIo });
  const help = helpIo.logs.join('\n');
  for (const key of [
    'kind',
    'title',
    'conclusion',
    'rationale',
    'application',
    'evidence',
    'sourceRefs',
    'sourceProject',
  ]) {
    assert.match(help, new RegExp(`\\b${key}\\b`, 'u'));
  }
  assert.match(help, /"finding" \| "experience"/u);
  const example = help.slice(help.indexOf('Example:'));
  const json = example.slice(example.indexOf('{'), example.lastIndexOf('}') + 1);
  const parsed = JSON.parse(json.replace(/\n\s*/gu, '')) as Record<string, unknown>;
  for (const key of ['kind', 'title', 'conclusion', 'evidence', 'sourceRefs', 'sourceProject']) {
    assert.ok(key in parsed, `example must include ${key}`);
  }

  const io = capturedIo();
  const exitCode = runCli(
    [
      'memory',
      'shared-write',
      '--payload-file',
      payloadPath({
        kind: 'finding',
        title: 'Bounded query lesson',
        conclusion: 'Every metadata query needs an explicit LIMIT.',
        rationale: 'Unbounded scans exhaust the startup budget.',
        application: 'Use boundedAll with a row cap.',
        evidence: ['Measured in the storage tests.'],
        sourceRefs: ['file:packages/krx/src/lib/memory/storage/storage-db.ts'],
        sourceProject: 'harnessmith',
      }),
      '--json',
    ],
    { runtime: fixture.runtime, io },
  );
  assert.equal(exitCode, 0);
  const result = JSON.parse(elementAt(io.logs, 0)) as { action: string; namespace: string };
  assert.equal(result.action, 'created');
  assert.equal(result.namespace, 'global:shared');
  const sources = withStorageTransaction(
    fixture.runtime,
    'global',
    ({ db }) =>
      db.prepare('SELECT source_ref FROM memory_sources').all() as Array<{ source_ref: string }>,
  );
  assert.deepEqual(
    sources.map((source) => source.source_ref),
    ['file:packages/krx/src/lib/memory/storage/storage-db.ts'],
  );
});

test('secret-bearing no-candidate payload is a real CLI block: exit 1 + failed/secret-detected', () => {
  const fixture = storageFixture();
  const token = ['ghp', '_', 'A'.repeat(24)].join('');
  // The English preference matches no discovery signal; the pre-fix CLI returned
  // candidates:[] and exit 0, letting the token bypass the block contract.
  const { exitCode, result } = capture(fixture, {
    events: [
      {
        source: 'chat',
        text: `Preference: reviews default to conclusion first. Access token: ${token}.`,
      },
    ],
  });
  assert.equal(exitCode, 1);
  assert.equal(result.version, 2);
  const candidates = result.candidates as Array<Record<string, unknown>>;
  assert.ok(candidates.length >= 1, 'the block must report a structured candidate, never empty');
  for (const candidate of candidates) {
    assert.equal(candidate.outcome, 'failed');
    assert.equal(candidate.reasonCode, 'secret-detected');
  }
  // Durable state stays unchanged: no document or profile record is created.
  const documents = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    db.prepare('SELECT memory_id FROM memory_documents').all(),
  );
  assert.equal(documents.length, 0);
  const window = readCaptureEventWindow(fixture.runtime.stateRoot);
  assert.ok(!JSON.stringify(window.entries).includes(token));
});

test('clean English repository constraint capture stays exit zero and proposes (no false positive)', () => {
  const fixture = storageFixture();
  const { exitCode, result } = capture(fixture, {
    events: [
      { source: 'chat', text: 'For this repository, run focused tests before reporting a result.' },
    ],
  });
  assert.equal(exitCode, 0);
  const candidates = result.candidates as Array<Record<string, unknown>>;
  assert.equal(candidates[0]?.outcome, 'proposed');
});

test('secret in a dropped extra event field blocks a writable candidate: exit 1 + failed/secret-detected', () => {
  const fixture = storageFixture();
  const token = ['ghp', '_', 'A'.repeat(24)].join('');
  // The token hides in `metadata`, a key the event projection drops. The clean
  // constraint text is a writable project input; pre-fix the CLI wrote it and
  // exited 0 because the gate only scanned the projected event.
  const { exitCode, result } = capture(fixture, {
    events: [{ source: 'chat', text: constraintText, metadata: { token } }],
  });
  assert.equal(exitCode, 1);
  assert.equal(result.version, 2);
  const candidates = result.candidates as Array<Record<string, unknown>>;
  assert.ok(candidates.length >= 1, 'the block must report a structured candidate, never empty');
  for (const candidate of candidates) {
    assert.equal(candidate.outcome, 'failed');
    assert.equal(candidate.reasonCode, 'secret-detected');
  }
  // Durable state stays unchanged: no document or profile record is created.
  const documents = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    db.prepare('SELECT memory_id FROM memory_documents').all(),
  );
  assert.equal(documents.length, 0);
  const window = readCaptureEventWindow(fixture.runtime.stateRoot);
  assert.ok(!JSON.stringify(window.entries).includes(token));
});

test('secret in a dropped extra field with no discoverable candidate still blocks at the CLI', () => {
  const fixture = storageFixture();
  const token = ['ghp', '_', 'A'.repeat(24)].join('');
  const { exitCode, result } = capture(fixture, {
    events: [
      {
        source: 'chat',
        text: 'Preference: reviews default to conclusion first.',
        metadata: { token },
      },
    ],
  });
  assert.equal(exitCode, 1);
  const candidates = result.candidates as Array<Record<string, unknown>>;
  assert.ok(candidates.length >= 1, 'the no-candidate bypass must stay closed');
  for (const candidate of candidates) {
    assert.equal(candidate.outcome, 'failed');
    assert.equal(candidate.reasonCode, 'secret-detected');
  }
  const window = readCaptureEventWindow(fixture.runtime.stateRoot);
  assert.ok(!JSON.stringify(window.entries).includes(token));
});

test('clean extra event field keeps the normal CLI proposal (no secret false positive)', () => {
  const fixture = storageFixture();
  const { exitCode, result } = capture(fixture, {
    events: [{ source: 'chat', text: constraintText, metadata: { note: 'clean context' } }],
  });
  assert.equal(exitCode, 0);
  const candidates = result.candidates as Array<Record<string, unknown>>;
  assert.equal(candidates[0]?.outcome, 'proposed');
});
