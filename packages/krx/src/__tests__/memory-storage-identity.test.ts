import assert from 'node:assert/strict';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { test } from 'vitest';
import {
  canonicalJsonFile,
  canonicalJsonString,
  canonicalSet,
} from '../lib/memory/storage/canonical-json.js';
import {
  bodySemanticDigest,
  conclusionSemanticDigest,
  documentContentDigest,
  normalizeBody,
  parseBodyDocument,
  profileContentDigest,
  renderBodyDocument,
} from '../lib/memory/storage/memory-digest.js';
import {
  documentBodyPath,
  isMemoryId,
  isMemoryNamespace,
  namespaceFromId,
  namespaceId,
  newMemoryId,
  projectNamespace,
} from '../lib/memory/storage/memory-identity.js';
import golden from './fixtures/memory-digest-golden-v1.json' with { type: 'json' };

test('canonical JSON sorts keys, normalizes NFC and ends file form with one LF', () => {
  assert.equal(canonicalJsonString(golden.canonical.input), golden.canonical.expected);
  assert.equal(canonicalJsonString({ a: 'e\u0301' }), canonicalJsonString({ a: 'é' }));
  assert.equal(canonicalJsonFile({ a: 1 }), '{"a":1}\n');
  assert.equal(canonicalJsonString({ a: -0 }), '{"a":0}');
  assert.deepEqual(canonicalSet(['b', 'a', 'b']), ['a', 'b']);
  assert.throws(() => canonicalJsonString({ a: Number.NaN }), /non-finite/);
  assert.throws(() => canonicalJsonString(undefined), /rejects undefined/);
  assert.equal(canonicalJsonString({ a: undefined }), '{}');
});

test('golden vectors freeze document and profile digests across implementations', () => {
  const metadata = golden.document.metadata as Parameters<typeof documentContentDigest>[0];
  assert.equal(
    documentContentDigest(metadata, golden.document.body),
    golden.document.expectedContentDigest,
  );
  assert.equal(
    conclusionSemanticDigest('finding', 'Golden conclusion.'),
    golden.document.expectedSemanticDigest,
  );
  assert.equal(
    bodySemanticDigest('input', 'Golden conclusion.'),
    golden.document.expectedBodySemanticDigest,
  );
  const profile = golden.profile.record as Parameters<typeof profileContentDigest>[0];
  assert.equal(profileContentDigest(profile), golden.profile.expectedContentDigest);
});

test('device-local revision and parentContentDigest never change contentDigest', () => {
  const metadata = golden.document.metadata as Parameters<typeof documentContentDigest>[0];
  const expected = golden.document.expectedContentDigest;
  assert.equal(
    documentContentDigest(
      { ...metadata, revision: 7, parentContentDigest: `sha256:${'ab'.repeat(32)}` },
      golden.document.body,
    ),
    expected,
  );
  const profile = golden.profile.record as Parameters<typeof profileContentDigest>[0];
  assert.equal(
    profileContentDigest({
      ...profile,
      revision: 9,
      parentContentDigest: `sha256:${'cd'.repeat(32)}`,
    }),
    golden.profile.expectedContentDigest,
  );
});

test('body or shared metadata changes always change contentDigest', () => {
  const metadata = golden.document.metadata as Parameters<typeof documentContentDigest>[0];
  const expected = golden.document.expectedContentDigest;
  assert.notEqual(documentContentDigest(metadata, `${golden.document.body}changed\n`), expected);
  assert.notEqual(
    documentContentDigest({ ...metadata, title: 'Changed' }, golden.document.body),
    expected,
  );
  assert.notEqual(
    documentContentDigest({ ...metadata, disclosure: 'project' }, golden.document.body),
    expected,
  );
  assert.notEqual(
    documentContentDigest(
      { ...metadata, relevance: { paths: [], workstreams: ['golden-task'], sessions: [] } },
      golden.document.body,
    ),
    expected,
  );
  assert.notEqual(
    documentContentDigest({ ...metadata, sourceRefs: ['file:README.md'] }, golden.document.body),
    expected,
  );
  const profile = golden.profile.record as Parameters<typeof profileContentDigest>[0];
  assert.notEqual(
    profileContentDigest({ ...profile, value: 'different' }),
    golden.profile.expectedContentDigest,
  );
});

test('semanticDigest normalizes whitespace but contentDigest keeps exact body', () => {
  assert.equal(
    conclusionSemanticDigest('finding', '  Golden   conclusion.  '),
    conclusionSemanticDigest('finding', 'Golden conclusion.'),
  );
  const metadata = golden.document.metadata as Parameters<typeof documentContentDigest>[0];
  assert.notEqual(
    documentContentDigest(metadata, normalizeBody('Golden  conclusion.')),
    documentContentDigest(metadata, normalizeBody('Golden conclusion.')),
  );
});

test('memoryId is a stable random identity, never a rowid or path', () => {
  const id = newMemoryId();
  assert.ok(isMemoryId(id));
  assert.notEqual(id, newMemoryId());
  assert.equal(isMemoryId('mem_1'), false);
  assert.equal(isMemoryId('1'), false);
  assert.equal(isMemoryId('content/global/mem_0123456789abcdef0123456789abcdef.md'), false);
});

test('namespace encoding is portable, injective and round-trips', () => {
  assert.ok(isMemoryNamespace('global'));
  assert.ok(isMemoryNamespace('global:shared'));
  const projectId = 'prj_01234567-89ab-cdef-0123-456789abcdef';
  assert.ok(isMemoryNamespace(`project:${projectId}`));
  assert.equal(isMemoryNamespace('project:not-a-uuid'), false);
  assert.equal(isMemoryNamespace('global:other'), false);
  assert.equal(namespaceId('global'), 'global');
  assert.equal(namespaceId('global:shared'), 'global-shared');
  assert.equal(namespaceId(projectNamespace(projectId)), `project-${projectId}`);
  for (const namespace of ['global', 'global:shared', projectNamespace(projectId)] as const) {
    assert.equal(namespaceFromId(namespaceId(namespace)), namespace);
  }
  assert.equal(
    documentBodyPath('global:shared', 'mem_0123456789abcdef0123456789abcdef'),
    'content/global-shared/mem_0123456789abcdef0123456789abcdef.md',
  );
});

test('body files carry only schemaVersion/memoryId identity; legacy frontmatter fails closed', () => {
  const id = 'mem_0123456789abcdef0123456789abcdef';
  const rendered = renderBodyDocument(id, '# Body\n');
  assert.equal(rendered, `---\nschemaVersion: 2\nmemoryId: ${id}\n---\n\n# Body\n`);
  const parsed = parseBodyDocument(rendered);
  assert.equal(parsed.memoryId, id);
  assert.equal(parsed.body, '# Body\n');

  const legacy = `---\ntitle: Old\nschema-version: 1\nmemory-kind: distilled\n---\n\n# Old\n`;
  assert.throws(
    () => parseBodyDocument(legacy),
    (error: unknown) => {
      assert.ok(error instanceof UnsupportedSchemaError);
      assert.equal(error.reasonCode, 'unsupported-schema');
      assert.equal(error.expectedVersion, 2);
      assert.deepEqual(Object.keys(error.payload()).sort(), [
        'artifact',
        'expectedVersion',
        'foundVersion',
        'nextAction',
        'reasonCode',
      ]);
      return true;
    },
  );
  assert.throws(() => parseBodyDocument('# No frontmatter\n'), UnsupportedSchemaError);
  const extraField = rendered.replace('schemaVersion: 2', 'schemaVersion: 2\ntitle: Extra');
  assert.throws(() => parseBodyDocument(extraField), UnsupportedSchemaError);
});
