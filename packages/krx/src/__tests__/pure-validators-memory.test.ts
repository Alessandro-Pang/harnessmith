import assert from 'node:assert/strict';
import { isUnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { test } from 'vitest';
import { validateDocumentPurpose } from '../lib/memory/core/memory-document-purpose.js';
import { resolveInputPolicy } from '../lib/memory/input/memory-input-policy.js';
import { writeGlobalShared } from '../lib/memory/shared/global-shared-writer.js';
import {
  anchorRefs,
  assertVerificationRecord,
  recordMatchesIdentity,
  verificationEvidenceRef,
} from '../lib/memory/verification/verification-record.js';
import { globalStorageFixture } from './helpers/memory-storage.js';

const digest = (char: string) => `sha256:${char.repeat(64)}`;
const projectId = 'prj_11111111-1111-4111-8111-111111111111';
const workspaceId = 'ws_22222222-2222-4222-8222-222222222222';

function verificationRecord(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    memoryId: 'mem_0123456789abcdef0123456789abcdef',
    contentDigest: digest('a'),
    projectId,
    workspaceId,
    anchors: [{ kind: 'file', ref: 'src/a.ts', observedDigest: digest('b') }],
    state: 'fresh',
    verifiedAt: '2026-11-29T00:00:00.000Z',
    evidenceRef: 'evidence:memory-verification/project-x/mem_0123456789abcdef0123456789abcdef.json',
    ...overrides,
  };
}

test('input policy rejects invalid modes, purposes, retentions and workstreams', () => {
  const base = { title: 'Input', source: 'chat' as const };
  assert.deepEqual(resolveInputPolicy(base), {
    mode: 'verbatim',
    purpose: 'explicit-retain',
    retention: 'durable',
  });
  assert.throws(
    () => resolveInputPolicy({ ...base, mode: 'bogus' as never }),
    /Input mode is required/,
  );
  assert.throws(
    () => resolveInputPolicy({ ...base, purpose: 'bogus' as never }),
    /Input purpose is required/,
  );
  assert.throws(
    () => resolveInputPolicy({ ...base, retention: 'bogus' as never }),
    /Input retention is required/,
  );
  assert.throws(
    () => resolveInputPolicy({ ...base, retention: 'workstream' }),
    /workstream is required for workstream retention/,
  );
  assert.throws(
    () => resolveInputPolicy({ ...base, workstream: 'multi\nline' }),
    /must be a non-empty single line/,
  );
  assert.throws(
    () => resolveInputPolicy({ ...base, workstream: '   ' }),
    /must be a non-empty single line/,
  );
  assert.throws(
    () => resolveInputPolicy({ ...base, retention: 'durable', workstream: 'ws' }),
    /Durable input must not declare a workstream/,
  );
  assert.deepEqual(resolveInputPolicy({ ...base, retention: 'workstream', workstream: ' ws-1 ' }), {
    mode: 'verbatim',
    purpose: 'explicit-retain',
    retention: 'workstream',
    workstream: 'ws-1',
  });
});

test('document purpose diagnostics enforce strict typed-writer metadata', () => {
  const strict = new Map<string, unknown>([
    ['type', 'analytical-finding'],
    ['title', 'Review finding'],
    ['description', 'Review finding description'],
    ['document-purpose', 'Review finding'],
    ['document-purpose-schema-version', 1],
  ]);
  assert.deepEqual(validateDocumentPurpose(strict), []);

  const codes = (metadata: Map<string, unknown>) =>
    validateDocumentPurpose(metadata).map((diagnostic) => diagnostic.code);

  assert.ok(
    codes(new Map([...strict, ['document-purpose-schema-version', 2]])).includes(
      'invalid-purpose-schema',
    ),
  );
  const missingPurpose = new Map(strict);
  missingPurpose.delete('document-purpose');
  assert.ok(codes(missingPurpose).includes('missing-purpose'));
  assert.ok(codes(new Map([...strict, ['document-purpose', '']])).includes('invalid-purpose'));
  assert.ok(
    codes(new Map([...strict, ['document-purpose', 'multi\nline']])).includes('invalid-purpose'),
  );
  assert.ok(codes(new Map([...strict, ['title', 'notes']])).includes('generic-title'));
  assert.ok(
    codes(new Map([...strict, ['description', 'related content']])).includes('generic-description'),
  );
  assert.ok(
    codes(new Map([...strict, ['document-purpose', 'Different purpose']])).includes(
      'purpose-title-mismatch',
    ),
  );
  assert.ok(
    codes(new Map([...strict, ['description', 'Unrelated text']])).includes(
      'description-title-mismatch',
    ),
  );

  // Advisory mode only warns for generic labels.
  const advisory = new Map<string, unknown>([
    ['type', 'decision'],
    ['title', 'notes'],
    ['description', 'notes'],
  ]);
  const diagnostics = validateDocumentPurpose(advisory);
  assert.ok(diagnostics.every((diagnostic) => diagnostic.severity === 'warning'));
});

test('verification records fail closed on every structural drift', () => {
  assert.doesNotThrow(() => assertVerificationRecord(verificationRecord()));
  assert.throws(
    () => assertVerificationRecord(null),
    (error: unknown) => isUnsupportedSchemaError(error),
  );
  assert.throws(
    () => assertVerificationRecord(verificationRecord({ schemaVersion: 2 })),
    (error: unknown) => isUnsupportedSchemaError(error),
  );
  assert.throws(() => assertVerificationRecord(verificationRecord({ memoryId: 'bad' })), /memory/i);
  assert.throws(
    () => assertVerificationRecord(verificationRecord({ contentDigest: 'bad' })),
    /invalid contentDigest/,
  );
  assert.throws(
    () => assertVerificationRecord(verificationRecord({ projectId: 'bad' })),
    /invalid project\/workspace identity/,
  );
  assert.throws(
    () => assertVerificationRecord(verificationRecord({ workspaceId: null })),
    /invalid project\/workspace identity/,
  );
  assert.throws(
    () => assertVerificationRecord(verificationRecord({ anchors: 'bad' })),
    /invalid anchors/,
  );
  assert.throws(
    () =>
      assertVerificationRecord(
        verificationRecord({ anchors: [{ kind: 'bogus', ref: 'a', observedDigest: digest('b') }] }),
      ),
    /invalid anchors/,
  );
  assert.throws(
    () =>
      assertVerificationRecord(
        verificationRecord({
          anchors: [
            { kind: 'file', ref: 'src/a.ts', observedDigest: digest('b') },
            { kind: 'file', ref: 'src/a.ts', observedDigest: digest('c') },
          ],
        }),
      ),
    /duplicate anchor refs/,
  );
  assert.throws(
    () => assertVerificationRecord(verificationRecord({ state: 'bogus' })),
    /invalid state/,
  );
  assert.throws(
    () => assertVerificationRecord(verificationRecord({ verifiedAt: null })),
    /requires anchors and verifiedAt/,
  );
  assert.throws(
    () => assertVerificationRecord(verificationRecord({ anchors: [] })),
    /requires anchors and verifiedAt/,
  );
  assert.throws(
    () => assertVerificationRecord(verificationRecord({ verifiedAt: 42 })),
    /invalid verifiedAt/,
  );
  assert.throws(
    () => assertVerificationRecord(verificationRecord({ evidenceRef: 'bad' })),
    /invalid evidenceRef/,
  );
  assert.throws(
    () => assertVerificationRecord(verificationRecord({ reasonCode: 42 })),
    /invalid reasonCode/,
  );
  assert.throws(
    () => assertVerificationRecord(verificationRecord({ corroboratedBy: [''] })),
    /invalid corroboratedBy/,
  );
  assert.doesNotThrow(() =>
    assertVerificationRecord(
      verificationRecord({ projectId: null, workspaceId: null, corroboratedBy: ['commit:abc'] }),
    ),
  );

  const record = verificationRecord() as never;
  assert.deepEqual(anchorRefs(record), ['src/a.ts']);
  assert.equal(recordMatchesIdentity(record, { projectId, workspaceId }), true);
  assert.equal(recordMatchesIdentity(record, { projectId: null, workspaceId: null }), false);
  assert.match(
    verificationEvidenceRef('global', 'mem_0123456789abcdef0123456789abcdef'),
    /^evidence:memory-verification\/global\/mem_/,
  );
});

test('global shared writer rejects invalid payloads before any storage write', () => {
  const { runtime } = globalStorageFixture();
  const base = {
    kind: 'finding' as const,
    title: 'Shared finding',
    conclusion: 'Conclusion.',
    rationale: 'Because.',
    application: 'Use it.',
    evidence: ['Suite.'],
    sourceRefs: ['test:fixture'],
    sourceProject: 'prj_source',
  };
  const io = { log() {}, error() {} };
  assert.throws(
    () => writeGlobalShared(runtime, { ...base, kind: 'bogus' as never }, io),
    /Invalid shared memory kind/,
  );
  assert.throws(
    () => writeGlobalShared(runtime, { ...base, title: '' }, io),
    /title must be one bounded line/,
  );
  assert.throws(
    () => writeGlobalShared(runtime, { ...base, title: 'x'.repeat(201) }, io),
    /title must be one bounded line/,
  );
  assert.throws(
    () => writeGlobalShared(runtime, { ...base, conclusion: '   ' }, io),
    /conclusion is required/,
  );
  const { rationale: _rationale, ...noRationale } = base;
  assert.throws(
    () => writeGlobalShared(runtime, noRationale, io),
    /requires rationale and application/,
  );
  assert.throws(
    () => writeGlobalShared(runtime, { ...base, evidence: [] }, io),
    /evidence is required/,
  );
  assert.throws(
    () => writeGlobalShared(runtime, { ...base, sourceRefs: [] }, io),
    /source references are required/,
  );
  assert.throws(
    () => writeGlobalShared(runtime, { ...base, sourceProject: '' }, io),
    /sourceProject is required/,
  );
  assert.throws(
    () => writeGlobalShared(runtime, { ...base, evidence: ['multi\nline'] }, io),
    /bounded single lines/,
  );
  assert.throws(
    () => writeGlobalShared(runtime, { ...base, title: 'AKIAIOSFODNN7EXAMPLE' }, io),
    /secret/i,
  );
  const { rationale: _r, application: _a, ...experienceOptions } = base;
  assert.doesNotThrow(() =>
    writeGlobalShared(runtime, { ...experienceOptions, kind: 'experience' }, io),
  );
});
