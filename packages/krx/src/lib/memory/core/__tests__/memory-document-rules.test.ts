import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo } from '../../../../__tests__/helpers/harness.js';
import {
  baseMetadata,
  doc,
  temporaryRoot,
} from '../../../../__tests__/helpers/memory-document-fixtures.js';
import { inputContentDigest } from '../../input/memory-input.js';
import { validateAutopilotDocumentRules } from '../rules/memory-autopilot-document-rules.js';
import { validateMemoryDocumentRules } from '../rules/memory-document-rules.js';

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
      'project',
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
        'project',
      ) > 0,
      JSON.stringify(overrides),
    );
    assert.match(negative.errors.join('\n'), pattern);
  }

  // Working memory without expires is advisory only.
  const advisory = capturedIo();
  const working = baseMetadata({ 'memory-kind': 'working' });
  assert.equal(
    validateMemoryDocumentRules(root, path, doc(working, ''), '', working, advisory, 'project'),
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
      'project',
    ),
    0,
  );
});

function profileMetadata(overrides: Record<string, unknown> = {}): Map<string, unknown> {
  return baseMetadata({
    title: 'User profile',
    description: 'User profile description',
    type: 'user-profile',
    project: 'global',
    ...overrides,
  });
}

const profileRecord = '- identity.current-role | Maintainer | explicit | high | 2026-11-29';

test('user profile is global-only, canonical and bounded to 32 unique entries', () => {
  const root = temporaryRoot();
  const profilePath = join(root, 'profile.md');
  const io = capturedIo();
  assert.equal(
    validateMemoryDocumentRules(
      root,
      profilePath,
      doc(profileMetadata(), `${profileRecord}\n`),
      `${profileRecord}\n`,
      profileMetadata(),
      io,
      'global',
    ),
    0,
  );
  assert.deepEqual(io.errors, []);

  const projectIo = capturedIo();
  assert.ok(
    validateMemoryDocumentRules(
      root,
      profilePath,
      doc(profileMetadata(), ''),
      '',
      profileMetadata(),
      projectIo,
      'project',
    ) > 0,
  );
  assert.match(projectIo.errors.join('\n'), /permitted only in global memory/);

  const wrongType = capturedIo();
  const decision = baseMetadata();
  assert.ok(
    validateMemoryDocumentRules(
      root,
      profilePath,
      doc(decision, ''),
      '',
      decision,
      wrongType,
      'global',
    ) > 0,
  );
  assert.match(wrongType.errors.join('\n'), /must declare type user-profile/);

  const wrongPath = capturedIo();
  const otherPath = join(root, 'distilled', 'profile-copy.md');
  assert.ok(
    validateMemoryDocumentRules(
      root,
      otherPath,
      doc(profileMetadata(), ''),
      '',
      profileMetadata(),
      wrongPath,
      'global',
    ) > 0,
  );
  assert.match(wrongPath.errors.join('\n'), /must be stored at profile.md/);

  const wrongKind = capturedIo();
  const workingProfile = profileMetadata({ 'memory-kind': 'working' });
  assert.ok(
    validateMemoryDocumentRules(
      root,
      profilePath,
      doc(workingProfile, ''),
      '',
      workingProfile,
      wrongKind,
      'global',
    ) > 0,
  );
  assert.match(wrongKind.errors.join('\n'), /global distilled memory/);

  const badAutopilot = capturedIo();
  const paused = profileMetadata({ 'profile-autopilot': 'bogus' });
  assert.ok(
    validateMemoryDocumentRules(
      root,
      profilePath,
      doc(paused, ''),
      '',
      paused,
      badAutopilot,
      'global',
    ) > 0,
  );
  assert.match(badAutopilot.errors.join('\n'), /Invalid user-profile autopilot state/);

  const tooMany = capturedIo();
  const manyRecords = Array.from(
    { length: 33 },
    (_, index) => `- key${index}.a | Conclusion | explicit | high | 2026-11-29`,
  ).join('\n');
  assert.ok(
    validateMemoryDocumentRules(
      root,
      profilePath,
      doc(profileMetadata(), manyRecords),
      manyRecords,
      profileMetadata(),
      tooMany,
      'global',
    ) > 0,
  );
  assert.match(tooMany.errors.join('\n'), /at most 32 active entries/);

  const nonCanonical = capturedIo();
  const starRecord = '* identity.current-role | Maintainer | explicit | high | 2026-11-29';
  assert.ok(
    validateMemoryDocumentRules(
      root,
      profilePath,
      doc(profileMetadata(), starRecord),
      starRecord,
      profileMetadata(),
      nonCanonical,
      'global',
    ) > 0,
  );
  assert.match(nonCanonical.errors.join('\n'), /Non-canonical user-profile entry/);

  const invalidEntry = capturedIo();
  const badDate = '- identity.current-role | Maintainer | explicit | high | 2026-02-30';
  assert.ok(
    validateMemoryDocumentRules(
      root,
      profilePath,
      doc(profileMetadata(), badDate),
      badDate,
      profileMetadata(),
      invalidEntry,
      'global',
    ) > 0,
  );
  assert.match(invalidEntry.errors.join('\n'), /Invalid user-profile entry/);

  const duplicate = capturedIo();
  const duplicateBody = `${profileRecord}\n${profileRecord}\n`;
  assert.ok(
    validateMemoryDocumentRules(
      root,
      profilePath,
      doc(profileMetadata(), duplicateBody),
      duplicateBody,
      profileMetadata(),
      duplicate,
      'global',
    ) > 0,
  );
  assert.match(duplicate.errors.join('\n'), /Duplicate user-profile key identity.current-role/);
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
