import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo } from '../../../../../__tests__/helpers/harness.js';
import {
  baseMetadata,
  doc,
  temporaryRoot,
} from '../../../../../__tests__/helpers/memory-document-fixtures.js';
import { taskValidationHooks } from '../../../../task/task-validation-hooks.js';
import { inputContentDigest } from '../../../input/memory-input.js';
import { validateAutopilotDocumentRules } from '../memory-autopilot-document-rules.js';
import { validateMemoryDocumentRules } from '../memory-document-rules.js';

test('document metadata and lifecycle rules reject every invalid field shape', () => {
  const root = temporaryRoot();
  const path = join(root, 'distilled', 'note.md');
  const io = capturedIo();
  assert.equal(
    validateMemoryDocumentRules(
      root,
      path,
      doc(baseMetadata(), ''),
      '',
      baseMetadata(),
      io,
      'task',
      taskValidationHooks,
    ),
    0,
  );
  assert.deepEqual(io.errors, []);

  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ title: undefined }, /Missing memory metadata title/],
    [{ title: '   ' }, /must be a non-empty string/],
    [{ title: 'bad\nline' }, /single safe display line/],
    [{ owners: 'not-an-array' }, /must be an array of strings/],
    [{ tags: [42] }, /must be an array of strings/],
    [{ 'memory-kind': 'bogus' }, /Invalid memory kind/],
    [{ status: 'bogus' }, /Invalid memory status/],
    [{ 'source-of-truth': true }, /must declare source-of-truth: false/],
    [{ 'schema-version': 2 }, /Unsupported memory schema/],
    [{ created: '2026-02-30' }, /Invalid created date/],
    [{ updated: '2026-11-28' }, /updated date precedes created date/],
    [{ status: 'superseded' }, /Superseded memory requires superseded-by/],
    [{ 'superseded-by': 'memory:' }, /canonical memory reference/],
    [{ 'derived-from': ['memory:distilled/a', 'bad'] }, /canonical memory reference/],
    [{ supersedes: 'not-a-reference' }, /canonical memory reference/],
    [{ expires: 'bogus' }, /Invalid expires date/],
  ];
  for (const [overrides, pattern] of cases) {
    const metadata = baseMetadata(overrides);
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) metadata.delete(key);
    }
    const negative = capturedIo();
    assert.ok(
      validateMemoryDocumentRules(
        root,
        path,
        doc(metadata, ''),
        '',
        metadata,
        negative,
        'task',
        taskValidationHooks,
      ) > 0,
      JSON.stringify(overrides),
    );
    assert.match(negative.errors.join('\n'), pattern);
  }

  // Working memory without expires is advisory only.
  const advisory = capturedIo();
  const working = baseMetadata({ 'memory-kind': 'working' });
  assert.equal(
    validateMemoryDocumentRules(
      root,
      path,
      doc(working, ''),
      '',
      working,
      advisory,
      'task',
      taskValidationHooks,
    ),
    0,
  );
  assert.match(advisory.errors.join('\n'), /WARNING Working memory should declare expires/);

  // Valid lifecycle references pass, including array supersedes.
  const linked = capturedIo();
  const linkedMetadata = baseMetadata({
    status: 'superseded',
    'superseded-by': 'memory:distilled/replacement',
    supersedes: ['memory:distilled/older'],
    'derived-from': 'memory:distilled/source',
  });
  assert.equal(
    validateMemoryDocumentRules(
      root,
      path,
      doc(linkedMetadata, ''),
      '',
      linkedMetadata,
      linked,
      'task',
      taskValidationHooks,
    ),
    0,
  );
});

test('the Task work-state root rejects user profile documents', () => {
  const root = temporaryRoot();
  const profilePath = join(root, 'profile.md');
  const profileMetadata = baseMetadata({
    title: 'User profile',
    description: 'User profile description',
    type: 'user-profile',
    project: 'global',
  });
  const io = capturedIo();
  assert.ok(
    validateMemoryDocumentRules(
      root,
      profilePath,
      doc(profileMetadata, ''),
      '',
      profileMetadata,
      io,
      'task',
      taskValidationHooks,
    ) > 0,
  );
  assert.match(io.errors.join('\n'), /permitted only in global memory/);

  // A user-profile type anywhere in the Task root is rejected too.
  const typed = capturedIo();
  assert.ok(
    validateMemoryDocumentRules(
      root,
      join(root, 'distilled', 'profile-copy.md'),
      doc(profileMetadata, ''),
      '',
      profileMetadata,
      typed,
      'task',
      taskValidationHooks,
    ) > 0,
  );
  assert.match(typed.errors.join('\n'), /permitted only in global memory/);
});

test('reserved index documents and archive locations keep their canonical identity', () => {
  const root = temporaryRoot();
  const indexMetadata = new Map<string, unknown>([
    ['type', 'agent-memory-index'],
    ['memory-kind', 'index'],
    ['status', 'active'],
  ]);
  const io = capturedIo();
  assert.equal(
    validateAutopilotDocumentRules(
      root,
      join(root, 'README.md'),
      '',
      '',
      indexMetadata,
      'project',
      io,
    ),
    0,
  );
  const wrongIndex = capturedIo();
  assert.ok(
    validateAutopilotDocumentRules(
      root,
      join(root, 'README.md'),
      '',
      '',
      new Map([...indexMetadata, ['status', 'archived']]),
      'project',
      wrongIndex,
    ) > 0,
  );
  assert.match(wrongIndex.errors.join('\n'), /Reserved memory document has an invalid identity/);

  const archivedNote = baseMetadata({ status: 'archived' });
  const archivePath = join(root, '_archive', '2026', '11', 'distilled', 'note.md');
  const archiveIo = capturedIo();
  assert.equal(
    validateAutopilotDocumentRules(root, archivePath, '', '', archivedNote, 'project', archiveIo),
    0,
  );
  const liveArchived = capturedIo();
  assert.ok(
    validateAutopilotDocumentRules(
      root,
      join(root, 'distilled', 'note.md'),
      '',
      '',
      archivedNote,
      'project',
      liveArchived,
    ) > 0,
  );
  assert.match(liveArchived.errors.join('\n'), /archived status must be stored under _archive/);
  const activeInArchive = capturedIo();
  assert.ok(
    validateAutopilotDocumentRules(
      root,
      archivePath,
      '',
      '',
      baseMetadata(),
      'project',
      activeInArchive,
    ) > 0,
  );
  assert.match(activeInArchive.errors.join('\n'), /under _archive must have archived status/);
});

test('input digest validation binds the stored digest to payload semantics', () => {
  const root = temporaryRoot();
  const path = join(root, 'inputs', '2026', '11', '29', 'capture.md');
  const content = '必须保留原始验收约束。\n';
  const body = `\n# 原始输入\n\n${content}`;
  const digest = `sha256:${inputContentDigest(content, 'chat', true)}`;
  const metadata = new Map<string, unknown>([
    ['memory-kind', 'input'],
    ['input-source', 'chat'],
    ['verbatim', true],
    ['content-digest', digest],
    ['tags', ['autopilot']],
  ]);
  const io = capturedIo();
  assert.equal(validateAutopilotDocumentRules(root, path, body, body, metadata, 'project', io), 0);

  const mismatch = capturedIo();
  assert.ok(
    validateAutopilotDocumentRules(
      root,
      path,
      body,
      body,
      new Map([...metadata, ['content-digest', `sha256:${'0'.repeat(64)}`]]),
      'project',
      mismatch,
    ) > 0,
  );
  assert.match(mismatch.errors.join('\n'), /digest does not match its payload semantics/);

  const missingDigest = capturedIo();
  const noDigest = new Map(metadata);
  noDigest.delete('content-digest');
  assert.ok(
    validateAutopilotDocumentRules(root, path, body, body, noDigest, 'project', missingDigest) > 0,
  );
  assert.match(missingDigest.errors.join('\n'), /Typed input requires content-digest metadata/);

  const unparseable = capturedIo();
  assert.ok(
    validateAutopilotDocumentRules(
      root,
      path,
      'plain body',
      'plain body',
      noDigest,
      'project',
      unparseable,
    ) > 0,
  );
  assert.match(unparseable.errors.join('\n'), /parseable capture body/);

  const verbatimDrift = capturedIo();
  assert.ok(
    validateAutopilotDocumentRules(
      root,
      path,
      body,
      body,
      new Map([...metadata, ['verbatim', false]]),
      'project',
      verbatimDrift,
    ) > 0,
  );
});
