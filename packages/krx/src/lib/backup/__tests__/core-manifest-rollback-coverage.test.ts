import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isUnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { onTestFinished, test } from 'vitest';
import { writeSyncBundle } from '../../../__tests__/helpers/backup-sync.js';
import { harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { removeCoreReference, upsertCoreReference } from '../../memory/core/memory-core.js';
import { ensureProjectBinding } from '../../memory/project/project-binding.js';
import { sha256Text } from '../../memory/storage/canonical-json.js';
import type { StorageOperationRow } from '../../memory/storage/write/write-journal.js';
import { rollbackBody } from '../../memory/storage/write/write-rollback.js';
import { readManifest, validateDirectoryEntry } from '../bundle/backup-manifest.js';
import {
  fileAction,
  identityConflicts,
  type PlannedResource,
  rejectDuplicateTargets,
} from '../restore/restore-plan-shared.js';

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'krx-core-manifest-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const coreContent = [
  '---',
  'title: Core',
  'updated: "2026-11-28"',
  '---',
  '## Active Work',
  '',
  '- existing note；memory:working/existing.md',
  '',
  '## Important Inputs',
  '',
  '- <输入来源与适用范围；创建后补充 memory 引用>',
  '',
].join('\n');

test('core reference upsert adds, deduplicates and strips matching pointers', () => {
  const added = upsertCoreReference(
    coreContent,
    'Active Work',
    '- new note；memory:working/alpha.md',
    'memory:working/alpha.md',
    '2026-11-29',
  );
  assert.match(added, /memory:working\/alpha\.md/);
  assert.match(added, /updated: "2026-11-29"/);
  // Identical entry is a no-op.
  assert.equal(
    upsertCoreReference(
      added,
      'Active Work',
      '- new note；memory:working/alpha.md',
      'memory:working/alpha.md',
      '2026-11-29',
    ),
    added,
  );
  // Updating the entry replaces the old line.
  const replaced = upsertCoreReference(
    added,
    'Active Work',
    '- renamed note；memory:working/alpha.md',
    'memory:working/alpha.md',
    '2026-11-30',
  );
  assert.match(replaced, /renamed note/);
  assert.ok(!replaced.includes('new note'));

  assert.throws(
    () =>
      upsertCoreReference(
        coreContent,
        'Active Work',
        'multi\nline',
        'memory:working/x.md',
        '2026-11-29',
      ),
    /single line/,
  );
  assert.throws(
    () =>
      upsertCoreReference(
        coreContent,
        'Distilled Memory',
        '- x；memory:distilled/x.md',
        'memory:distilled/x.md',
        '2026-11-29',
      ),
    /must appear exactly once/,
  );
  const nonCanonical = coreContent.replace('## Active Work', '##  Active Work');
  assert.throws(
    () =>
      upsertCoreReference(
        nonCanonical,
        'Active Work',
        '- x；memory:working/x.md',
        'memory:working/x.md',
        '2026-11-29',
      ),
    /canonical heading/,
  );
  const ambiguous = coreContent.replace(
    '- existing note；memory:working/existing.md',
    '- a；memory:working/existing.md\n- b；memory:working/existing.md',
  );
  assert.throws(
    () =>
      upsertCoreReference(
        ambiguous,
        'Active Work',
        '- x；memory:working/existing.md',
        'memory:working/existing.md',
        '2026-11-29',
      ),
    /Ambiguous memory core reference/,
  );

  // A line carrying another pointer keeps that pointer when one matches.
  const mixed = coreContent.replace(
    '- existing note；memory:working/existing.md',
    '- mixed；memory:working/existing.md memory:working/keep.md',
  );
  const stripped = upsertCoreReference(
    mixed,
    'Active Work',
    '- replacement；memory:working/existing.md',
    'memory:working/existing.md',
    '2026-11-29',
  );
  assert.match(stripped, /memory:working\/keep\.md/);
  assert.match(stripped, /replacement/);

  // Placeholder sections drop their placeholder once a real entry lands.
  const input = upsertCoreReference(
    coreContent,
    'Important Inputs',
    '- constraint；memory:inputs/2026-11-29/a.md',
    'memory:inputs/2026-11-29/a.md',
    '2026-11-29',
  );
  assert.ok(!input.includes('输入来源与适用范围'));
});

test('core reference removal keeps unrelated pointers and is idempotent', () => {
  const removed = removeCoreReference(
    coreContent,
    'Active Work',
    'memory:working/existing.md',
    '2026-11-29',
  );
  assert.ok(!removed.includes('memory:working/existing.md'));
  assert.equal(
    removeCoreReference(removed, 'Active Work', 'memory:working/existing.md', '2026-11-29'),
    removed,
  );
  assert.equal(
    removeCoreReference(coreContent, 'Active Work', 'memory:working/absent.md', '2026-11-29'),
    coreContent,
  );

  const mixed = coreContent.replace(
    '- existing note；memory:working/existing.md',
    '- mixed；memory:working/existing.md memory:working/keep.md',
  );
  const stripped = removeCoreReference(
    mixed,
    'Active Work',
    'memory:working/existing.md',
    '2026-11-29',
  );
  assert.match(stripped, /memory:working\/keep\.md/);
  assert.ok(!stripped.includes('memory:working/existing.md'));

  const ambiguous = coreContent.replace(
    '- existing note；memory:working/existing.md',
    '- a；memory:working/existing.md\n- b；memory:working/existing.md',
  );
  assert.throws(
    () => removeCoreReference(ambiguous, 'Active Work', 'memory:working/existing.md', '2026-11-29'),
    /Ambiguous memory core reference/,
  );
});

test('restore file actions distinguish create, present, conflict and unsafe targets', () => {
  const root = tempRoot();
  const target = join(root, 'file.md');
  assert.deepEqual(fileAction(root, target, 'content'), {
    action: 'create',
    path: target,
    content: 'content',
  });
  writeFileSync(target, 'content');
  assert.deepEqual(fileAction(root, target, 'content'), { action: 'already-present' });
  assert.deepEqual(fileAction(root, target, 'other'), { action: 'conflict' });
  const directory = join(root, 'dir');
  mkdirSync(directory);
  assert.throws(() => fileAction(root, directory, 'content'), /Unsafe restore target/);
  symlinkSync(target, join(root, 'link.md'));
  assert.throws(() => fileAction(root, join(root, 'link.md'), 'content'), /Unsafe/);
});

test('identity conflicts and duplicate targets fail closed before restore writes', () => {
  const root = tempRoot();
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  const inspected = {
    manifest: {
      scope: 'project',
      project: {
        projectId: 'prj_11111111-1111-4111-8111-111111111111',
        displayName: 'x',
        remoteAliases: ['github.com/team/example'],
      },
    },
  } as never;
  assert.deepEqual(identityConflicts(runtime, inspected, projectRoot), []);
  assert.deepEqual(
    identityConflicts(runtime, { manifest: { scope: 'global' } } as never, projectRoot),
    [],
  );

  ensureProjectBinding({
    stateRoot: runtime.stateRoot,
    projectRoot,
    remoteUrls: [],
    projectId: 'prj_22222222-2222-4222-8222-222222222222',
    identityHint: {
      projectId: 'prj_22222222-2222-4222-8222-222222222222',
      displayName: 'other',
      remoteAliases: [],
    },
  });
  assert.deepEqual(identityConflicts(runtime, inspected, projectRoot), [
    { path: projectRoot, reasonCode: 'project-identity-conflict' },
  ]);

  const planned: PlannedResource[] = [
    {
      proposal: {
        path: 'a',
        role: 'durable',
        sourceDigest: 'x',
        action: 'create',
        targetPath: join(root, 'same.md'),
      },
      entry: { path: join(root, 'same.md'), content: 'a' },
    },
    {
      proposal: {
        path: 'b',
        role: 'durable',
        sourceDigest: 'y',
        action: 'create',
        targetPath: join(root, 'same.md'),
      },
      entry: { path: join(root, 'same.md'), content: 'b' },
    },
  ];
  rejectDuplicateTargets(planned);
  for (const resource of planned) {
    assert.equal(resource.proposal.action, 'conflict');
    assert.equal(resource.entry, undefined);
    assert.equal(resource.conflict?.reasonCode, 'duplicate-target-path');
  }
});

function operation(overrides: Partial<StorageOperationRow>): StorageOperationRow {
  return {
    operation_id: 'op_0123456789abcdef0123456789abcdef',
    phase: 'body-replaced',
    memory_id: 'mem_0123456789abcdef0123456789abcdef',
    namespace: 'global',
    body_path: 'content/global/mem_0123456789abcdef0123456789abcdef.md',
    staging_path: 'staging/op_0123456789abcdef0123456789abcdef.md',
    preimage_path: null,
    preimage_existed: 0,
    content_digest: `sha256:${'a'.repeat(64)}`,
    body_file_digest: `sha256:${'b'.repeat(64)}`,
    expected_revision: null,
    created_at: '2026-11-29T00:00:00.000Z',
    updated_at: '2026-11-29T00:00:00.000Z',
    ...overrides,
  } as StorageOperationRow;
}

function storageRoot(): string {
  const root = tempRoot();
  mkdirSync(join(root, 'content', 'global'), { recursive: true });
  mkdirSync(join(root, 'staging'), { recursive: true });
  mkdirSync(join(root, 'recovery'), { recursive: true });
  return root;
}

function writeBody(root: string, relative: string, content: string): void {
  writeFileSync(join(root, relative), content, { mode: 0o600 });
}

test('rollbackBody restores pre-images and reports every drift without guessing', () => {
  const bodyPath = 'content/global/mem_0123456789abcdef0123456789abcdef.md';
  const stagingPath = 'staging/op_0123456789abcdef0123456789abcdef.md';
  const preimagePath = 'recovery/op_0123456789abcdef0123456789abcdef.preimage.md';
  const attempted = 'attempted body\n';
  const attemptedDigest = sha256Text(attempted);

  // Matching body without pre-image is removed; matching staging is cleaned.
  const created = storageRoot();
  writeBody(created, bodyPath, attempted);
  writeBody(created, stagingPath, attempted);
  assert.deepEqual(rollbackBody(created, operation({ body_file_digest: attemptedDigest })), []);

  // Matching body with pre-image restores the exact pre-image bytes.
  const updated = storageRoot();
  writeBody(updated, bodyPath, attempted);
  writeBody(updated, preimagePath, 'original body\n');
  assert.deepEqual(
    rollbackBody(
      updated,
      operation({
        body_file_digest: attemptedDigest,
        preimage_path: preimagePath,
        preimage_existed: 1,
      }),
    ),
    [],
  );

  // A drifted body with a pre-image is retained and reported.
  const drifted = storageRoot();
  writeBody(drifted, bodyPath, 'manual edit\n');
  writeBody(drifted, preimagePath, 'original body\n');
  const driftErrors = rollbackBody(
    drifted,
    operation({
      body_file_digest: attemptedDigest,
      preimage_path: preimagePath,
      preimage_existed: 1,
    }),
  );
  assert.match(driftErrors[0] ?? '', /body was modified outside the operation/);

  // A drifted body without a pre-image is reported as well.
  const noPreimage = storageRoot();
  writeBody(noPreimage, bodyPath, 'manual edit\n');
  assert.match(
    rollbackBody(noPreimage, operation({ body_file_digest: attemptedDigest }))[0] ?? '',
    /body was modified outside the operation/,
  );

  // An unreadable body fails closed.
  const unreadable = storageRoot();
  writeBody(unreadable, bodyPath, attempted);
  chmodSync(join(unreadable, bodyPath), 0o644);
  assert.match(
    rollbackBody(unreadable, operation({ body_file_digest: attemptedDigest }))[0] ?? '',
    /body rollback failed/,
  );

  // Drifted staging content is retained and reported.
  const stagingDrift = storageRoot();
  writeBody(stagingDrift, stagingPath, 'different staging\n');
  assert.match(
    rollbackBody(stagingDrift, operation({ body_file_digest: attemptedDigest }))[0] ?? '',
    /staging content drifted/,
  );

  // Unreadable staging is reported.
  const stagingUnreadable = storageRoot();
  writeBody(stagingUnreadable, stagingPath, attempted);
  chmodSync(join(stagingUnreadable, stagingPath), 0o644);
  assert.match(
    rollbackBody(stagingUnreadable, operation({ body_file_digest: attemptedDigest }))[0] ?? '',
    /staging cleanup failed/,
  );

  // A pre-image that cannot be removed is reported as unresolved.
  const preimageBlocked = storageRoot();
  mkdirSync(join(preimageBlocked, preimagePath), { recursive: true });
  assert.match(
    rollbackBody(
      preimageBlocked,
      operation({
        body_file_digest: attemptedDigest,
        preimage_path: preimagePath,
        preimage_existed: 1,
      }),
    )[0] ?? '',
    /pre-image cleanup failed/,
  );
});

test('backup manifest reading rejects schema drift, digests and unsafe entries', () => {
  const root = tempRoot();
  const bundleRoot = join(root, 'bundle');
  const manifest = writeSyncBundle(
    bundleRoot,
    [{ path: 'records/global/mem_0123456789abcdef0123456789abcdef.json', content: '{}' }],
    { scope: 'global' },
  );
  assert.equal(readManifest(bundleRoot).bundleDigest, manifest.bundleDigest);

  const manifestPath = join(bundleRoot, 'manifest.json');
  const rewrite = (value: unknown) => writeFileSync(manifestPath, JSON.stringify(value, null, 2));

  rewrite({ ...manifest, schemaVersion: 1 });
  assert.throws(
    () => readManifest(bundleRoot),
    (error: unknown) => isUnsupportedSchemaError(error),
  );
  writeFileSync(manifestPath, '42');
  assert.throws(() => readManifest(bundleRoot), /must be a JSON object/);

  rewrite({ ...manifest, contentClasses: [] });
  assert.throws(() => readManifest(bundleRoot), /content classes do not match/);
  rewrite({ ...manifest, sourceDigest: `sha256:${'f'.repeat(64)}` });
  assert.throws(() => readManifest(bundleRoot), /source digest mismatch/);
  rewrite({ ...manifest, bundleDigest: `sha256:${'f'.repeat(64)}` });
  assert.throws(() => readManifest(bundleRoot), /bundle digest mismatch/);
  rewrite({
    ...manifest,
    resources: [...manifest.resources, { ...manifest.resources[0] }],
  });
  assert.throws(() => readManifest(bundleRoot), /Duplicate backup resource path/);

  rmSync(manifestPath);
  symlinkSync(join(root, 'elsewhere.json'), manifestPath);
  assert.throws(() => readManifest(bundleRoot), /non-linked regular file/);
  assert.throws(() => validateDirectoryEntry(join(root, 'absent')), /ENOENT/);
});
