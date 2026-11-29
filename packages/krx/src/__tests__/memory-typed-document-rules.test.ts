import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  isCanonicalUserProfileRecord,
  parseUserProfileRecords,
} from '../lib/filesystem/user-profile-record.js';
import { validateInputDocumentRules } from '../lib/memory/core/memory-input-document-rules.js';
import { findingDigest, findingSection } from '../lib/memory/finding/memory-finding.js';
import {
  validateExperienceSemantics,
  validateFindingDocument,
} from '../lib/memory/finding/memory-finding-document-rules.js';
import {
  assertSourceReferenceBoundary,
  inputContentDigest,
  normalizedInputContent,
  parseInputBody,
  typedContentDigest,
} from '../lib/memory/input/memory-input.js';
import { capturedIo } from './helpers/harness.js';

function findingBody(conclusion: string): string {
  return [
    '# 结论',
    '',
    conclusion,
    '',
    '# 理由',
    '',
    'Evidence was reviewed line by line.',
    '',
    '# 应用',
    '',
    'Add the negative regression tests.',
    '',
    '# 证据',
    '',
    '- packages/krx/src/lib/memory',
    '',
  ].join('\n');
}

const conclusion = 'Coverage gap concentrates in the legacy document rule chain.';

function findingMetadata(overrides: Record<string, unknown> = {}): Map<string, unknown> {
  return new Map<string, unknown>([
    ['type', 'analytical-finding'],
    ['finding-schema-version', 2],
    ['finding-kind', 'review'],
    ['fact-class', 'settled-fact'],
    ['retention', 'durable'],
    ['memory-kind', 'distilled'],
    ['source-refs', ['commit:abc123def456']],
    ['finding-digest', `sha256:${findingDigest('review', normalizedInputContent(conclusion))}`],
    ...Object.entries(overrides),
  ]);
}

test('findingSection extracts bounded sections and findingDigest separates kinds', () => {
  const body = findingBody(conclusion);
  assert.equal(findingSection(body, '结论'), conclusion);
  assert.equal(findingSection(body, '证据'), '- packages/krx/src/lib/memory');
  assert.equal(findingSection(body, '不存在'), undefined);
  assert.equal(findingSection('# 结论\n\n', '结论'), '');
  assert.notEqual(findingDigest('review', conclusion), findingDigest('analysis', conclusion));
  assert.equal(findingDigest('review', `  ${conclusion}\r\n`), findingDigest('review', conclusion));
  assert.equal(typedContentDigest('review', conclusion), findingDigest('review', conclusion));
});

test('a valid durable finding passes and every identity drift is reported', () => {
  const io = capturedIo();
  assert.equal(validateFindingDocument('f.md', findingBody(conclusion), findingMetadata(), io), 0);
  assert.deepEqual(io.errors, []);

  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ 'finding-schema-version': '2' }, /Invalid typed finding identity or schema/],
    [{ type: 'note' }, /Invalid typed finding identity or schema/],
    [{ 'fact-class': 'bogus' }, /valid fact class/],
    [{ 'fact-class': 'formal-fact' }, /cannot declare formal fact authority/],
    [{ 'finding-kind': 'bogus' }, /Invalid finding kind/],
    [{ 'source-refs': [] }, /requires source references/],
    [{ 'source-refs': 'commit:abc' }, /requires source references/],
    [{ 'source-refs': [42] }, /bounded single lines/],
    [{ 'source-refs': ['multi\nline'] }, /bounded single lines/],
    [{ 'source-refs': ['x'.repeat(501)] }, /bounded single lines/],
    [{ 'source-refs': ['/etc/passwd'] }, /Invalid typed finding source reference/],
    [{ retention: 'bogus' }, /Invalid finding retention/],
    [{ retention: 'workstream' }, /Workstream finding must use working memory/],
    [{ retention: 'workstream', 'memory-kind': 'working' }, /stable workstream identifier/],
    [{ retention: 'workstream', 'memory-kind': 'working', workstream: 'ws-1' }, /valid expiry/],
    [
      {
        retention: 'workstream',
        'memory-kind': 'working',
        workstream: 'ws-1',
        expires: '2026-02-30',
      },
      /valid expiry/,
    ],
    [
      { retention: 'durable', 'memory-kind': 'working' },
      /Durable finding must use distilled memory/,
    ],
    [{ retention: 'durable', workstream: 'ws-1' }, /must not declare workstream or expiry/],
    [{ retention: 'durable', 'fact-class': 'current-state' }, /cannot retain current-state/],
    [{ retention: 'durable', 'fact-class': 'recovery-state' }, /cannot retain recovery-state/],
    [{ 'finding-digest': 'sha256:wrong' }, /digest does not match its conclusion/],
  ];
  for (const [overrides, pattern] of cases) {
    const negative = capturedIo();
    const failures = validateFindingDocument(
      'f.md',
      findingBody(conclusion),
      findingMetadata(overrides),
      negative,
    );
    assert.ok(failures > 0, JSON.stringify(overrides));
    assert.match(negative.errors.join('\n'), pattern);
  }

  // A non-finding document without a digest is outside the typed contract.
  const plain = capturedIo();
  assert.equal(validateFindingDocument('f.md', '', new Map([['type', 'decision']]), plain), 0);
  assert.deepEqual(plain.errors, []);
});

test('finding sections and evidence list items are mandatory', () => {
  const io = capturedIo();
  const failures = validateFindingDocument(
    'f.md',
    '# 结论\n\nOnly a conclusion.\n',
    findingMetadata(),
    io,
  );
  assert.ok(failures >= 3);
  assert.match(io.errors.join('\n'), /non-empty 理由 section/);
  assert.match(io.errors.join('\n'), /non-empty 应用 section/);
  assert.match(io.errors.join('\n'), /non-empty 证据 section/);

  const noList = capturedIo();
  const body = findingBody(conclusion).replace('- packages/krx/src/lib/memory', 'plain evidence');
  assert.ok(validateFindingDocument('f.md', body, findingMetadata(), noList) > 0);
  assert.match(noList.errors.join('\n'), /at least one list item/);
});

test('a valid workstream finding passes with working memory, workstream and expiry', () => {
  const io = capturedIo();
  const metadata = findingMetadata({
    retention: 'workstream',
    'memory-kind': 'working',
    workstream: 'ws-1',
    expires: '2026-12-31',
    'fact-class': 'current-state',
  });
  assert.equal(validateFindingDocument('f.md', findingBody(conclusion), metadata, io), 0);
  assert.deepEqual(io.errors, []);
});

test('experience semantics require schema 2, sections and bounded sources', () => {
  const metadata = new Map<string, unknown>([
    ['type', 'operational-experience'],
    ['experience-schema-version', 2],
    ['source-refs', ['session:s1']],
  ]);
  const io = capturedIo();
  assert.equal(validateExperienceSemantics('e.md', findingBody(conclusion), metadata, io), 0);

  const unsupported = capturedIo();
  assert.equal(
    validateExperienceSemantics(
      'e.md',
      findingBody(conclusion),
      new Map([...metadata, ['experience-schema-version', 1]]),
      unsupported,
    ),
    1,
  );
  assert.match(unsupported.errors.join('\n'), /Unsupported experience schema/);

  const missing = capturedIo();
  assert.ok(validateExperienceSemantics('e.md', '# 结论\n\nx\n', metadata, missing) >= 3);
  assert.match(missing.errors.join('\n'), /Typed experience v2 requires/);

  const badRefs = capturedIo();
  assert.ok(
    validateExperienceSemantics(
      'e.md',
      findingBody(conclusion),
      new Map([...metadata, ['source-refs', ['~/secret']]]),
      badRefs,
    ) > 0,
  );
  assert.match(badRefs.errors.join('\n'), /Invalid typed experience source reference/);

  const plain = capturedIo();
  assert.equal(validateExperienceSemantics('e.md', '', new Map([['type', 'decision']]), plain), 0);
});

test('source reference boundary rejects absolute, traversal and empty typed pointers', () => {
  assert.doesNotThrow(() =>
    assertSourceReferenceBoundary(
      ['src/a.ts', 'task:alpha', 'verifier:git rev-parse HEAD'],
      'Finding',
    ),
  );
  const negatives = [
    '/absolute/path',
    '\\\\server\\share',
    '~/home',
    'C:/windows',
    'a/../b',
    'a\\..\\b',
    'task:',
    '1bad:scheme',
    'task:/absolute',
    'task:C:\\windows',
    'task:a/../b',
  ];
  for (const reference of negatives) {
    assert.throws(
      () => assertSourceReferenceBoundary([reference], 'Experience'),
      /Experience/,
      reference,
    );
  }
  assert.throws(
    () => assertSourceReferenceBoundary([42 as unknown as string], 'Finding'),
    /bounded strings/,
  );
});

test('input body parsing and digest bind verbatim semantics to the source', () => {
  const verbatim = parseInputBody('\n# 原始输入\n\nraw text\n');
  assert.deepEqual(verbatim, { content: 'raw text\n', verbatim: true });
  const summary = parseInputBody('# 可靠摘要\n\nsummary text');
  assert.deepEqual(summary, { content: 'summary text', verbatim: false });
  assert.equal(parseInputBody('# 其它\n\ncontent'), undefined);
  assert.equal(parseInputBody('no heading'), undefined);

  const digest = inputContentDigest('raw text\n', 'chat', true);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.notEqual(digest, inputContentDigest('raw text\n', 'file', true));
  assert.notEqual(digest, inputContentDigest('raw text\n', 'chat', false));
  // Summary mode normalizes before hashing; verbatim mode must not.
  assert.equal(
    inputContentDigest('  café\r\n', 'chat', false),
    inputContentDigest('café', 'chat', false),
  );
  assert.notEqual(
    inputContentDigest('  café\r\n', 'chat', true),
    inputContentDigest('café', 'chat', true),
  );
  assert.equal(normalizedInputContent('  a\r\nb\r'), 'a\nb');
});

function inputMetadata(overrides: Record<string, unknown> = {}): Map<string, unknown> {
  return new Map<string, unknown>([
    ['memory-kind', 'input'],
    ['input-source', 'chat'],
    ['verbatim', true],
    ['input-schema-version', 2],
    ['input-purpose', 'constraint'],
    ['retention', 'workstream'],
    ['workstream', 'ws-1'],
    ['status', 'active'],
    ...Object.entries(overrides),
  ]);
}

test('input document rules enforce source, verbatim, schema, policy and closure', () => {
  const io = capturedIo();
  assert.equal(validateInputDocumentRules('i.md', inputMetadata(), io), 0);
  assert.deepEqual(io.errors, []);

  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ 'input-source': 'bogus' }, /valid input-source/],
    [{ verbatim: 'yes' }, /boolean verbatim/],
    [{ 'input-schema-version': 1 }, /input-schema-version 2/],
    [{ 'input-purpose': 'bogus' }, /valid input-purpose/],
    [{ retention: 'bogus' }, /valid retention policy/],
    [{ retention: 'workstream', workstream: '  ' }, /workstream is required/],
    [{ retention: 'workstream', workstream: 'bad\nline' }, /workstream is required/],
    [{ retention: 'durable', workstream: 'ws-1' }, /must not declare a workstream/],
    [{ 'consumed-by': '' }, /consumed-by must be a non-empty safe display line/],
    [{ 'consumed-by': 'bad\nline' }, /consumed-by must be a non-empty safe display line/],
    [{ status: 'complete' }, /requires a closed date/],
    [{ status: 'complete', closed: '2026-11-29' }, /valid close-reason/],
    [{ status: 'complete', closed: '2026-11-29', 'close-reason': 'bogus' }, /valid close-reason/],
  ];
  for (const [overrides, pattern] of cases) {
    const negative = capturedIo();
    assert.ok(
      validateInputDocumentRules('i.md', inputMetadata(overrides), negative) > 0,
      JSON.stringify(overrides),
    );
    assert.match(negative.errors.join('\n'), pattern);
  }

  const closed = capturedIo();
  assert.equal(
    validateInputDocumentRules(
      'i.md',
      inputMetadata({ status: 'complete', closed: '2026-11-29', 'close-reason': 'consumed' }),
      closed,
    ),
    0,
  );
  const durable = capturedIo();
  assert.equal(
    validateInputDocumentRules(
      'i.md',
      inputMetadata({ retention: 'durable', workstream: undefined }),
      durable,
    ),
    0,
  );
  const plain = capturedIo();
  assert.equal(
    validateInputDocumentRules('i.md', new Map([['memory-kind', 'distilled']]), plain),
    0,
  );
});

test('user profile records parse canonical entries and reject malformed ones', () => {
  const canonical = '- identity.current-role | Maintainer | explicit | high | 2026-11-29';
  const records = parseUserProfileRecords(
    [
      canonical,
      '* identity.other | Non-canonical marker | observed | low | 2026-11-29',
      'plain text',
    ].join('\n'),
  );
  assert.equal(records.length, 2);
  const first = records[0];
  const second = records[1];
  assert.ok(first);
  assert.ok(second);
  assert.equal(first.canonicalMarker, true);
  assert.equal(first.key, 'identity.current-role');
  assert.equal(first.semanticEntry, '- identity.current-role | Maintainer | explicit | high');
  assert.equal(isCanonicalUserProfileRecord(first), true);
  assert.equal(second.canonicalMarker, false);
  assert.equal(isCanonicalUserProfileRecord(second), false);

  const invalidDate = parseUserProfileRecords('- a.b | Conclusion | explicit | high | 2026-02-30');
  assert.ok(invalidDate[0]);
  assert.equal(isCanonicalUserProfileRecord(invalidDate[0]), false);
  const longKey = parseUserProfileRecords(
    `- ${'k'.repeat(101)} | Conclusion | explicit | high | 2026-11-29`,
  );
  assert.ok(longKey[0]);
  assert.equal(isCanonicalUserProfileRecord(longKey[0]), false);
  const malformed = parseUserProfileRecords('- not a record payload');
  assert.ok(malformed[0]);
  assert.equal(malformed[0].semanticEntry, undefined);
  assert.equal(isCanonicalUserProfileRecord(malformed[0]), false);
  assert.deepEqual(parseUserProfileRecords('no records here'), []);
});
