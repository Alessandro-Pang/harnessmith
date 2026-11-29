import assert from 'node:assert/strict';
import { isUnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { test } from 'vitest';
import type {
  BackupResourceContent,
  DeletionControlsFile,
  ProjectBackupManifest,
} from '../lib/backup/bundle/backup-contract.js';
import {
  canonicalDeletionControls,
  deletionControlDigest,
  deletionControlsPath,
  portableResourcePath,
  profileResourcePath,
  recordContentClass,
  resourceRoleMatches,
  validateTransferBriefResource,
} from '../lib/backup/bundle/backup-paths.js';
import {
  parseDeletionControls,
  parsePortableMemoryRecord,
  parsePortableProfileRecord,
  validateBundleRecords,
} from '../lib/backup/bundle/backup-record-inspect.js';
import { canonicalJsonFile } from '../lib/memory/storage/canonical-json.js';
import { profileContentDigest, renderBodyDocument } from '../lib/memory/storage/memory-digest.js';
import { namespaceId, projectNamespace } from '../lib/memory/storage/memory-identity.js';
import { recordPairResources } from './helpers/backup-sync.js';

const projectId = 'prj_11111111-1111-4111-8111-111111111111';
const namespace = projectNamespace(projectId);
const memoryId = 'mem_0123456789abcdef0123456789abcdef';

function projectManifest(): ProjectBackupManifest {
  return {
    scope: 'project',
    project: { projectId, displayName: 'inspect', remoteAliases: [] },
  } as unknown as ProjectBackupManifest;
}

function globalManifest(): ProjectBackupManifest {
  return { scope: 'global', global: { includeProfile: true } } as unknown as ProjectBackupManifest;
}

function pair(
  role: 'durable' | 'closed-history' | 'sensitive-history' = 'durable',
): BackupResourceContent[] {
  const [metadata, body] = recordPairResources(namespace, memoryId);
  return [
    { ...metadata, role, encoding: 'utf8', bytes: metadata.content.length, sha256: '' },
    { ...body, role, encoding: 'utf8', bytes: body.content.length, sha256: '' },
  ];
}

function profileRecord(): BackupResourceContent {
  const base = {
    schemaVersion: 2 as const,
    key: 'engineering.module-boundary',
    value: 'Prefers decoupled modules',
    evidence: 'explicit' as const,
    confidence: 'high' as const,
    sourceRef: 'test:fixture',
    createdAt: '2026-11-29T00:00:00.000Z',
    updatedAt: '2026-11-29T00:00:00.000Z',
  };
  const contentDigest = profileContentDigest({ ...base, revision: 0 });
  return {
    path: 'profiles/engineering.module-boundary.json',
    role: 'profile',
    encoding: 'utf8',
    bytes: 0,
    sha256: '',
    content: canonicalJsonFile({ ...base, contentDigest }),
  };
}

function controlsFile(overrides: Partial<DeletionControlsFile> = {}): DeletionControlsFile {
  const controls = canonicalDeletionControls([
    {
      namespace,
      memoryId,
      typedIdentity: { type: 'finding', kind: 'distilled' },
      contentDigest: `sha256:${'a'.repeat(64)}`,
      deletedAt: '2026-11-29T00:00:00.000Z',
    },
  ]);
  const file: DeletionControlsFile = {
    format: 'kyrbis-deletion-controls',
    schemaVersion: 2,
    kind: 'deletion-controls',
    controls,
    controlDigest: '',
    ...overrides,
  };
  file.controlDigest = deletionControlDigest(file);
  return file;
}

function controlsResource(file: DeletionControlsFile): BackupResourceContent {
  return {
    path: deletionControlsPath,
    role: 'deletion-controls',
    encoding: 'utf8',
    bytes: 0,
    sha256: '',
    content: canonicalJsonFile(file),
  };
}

test('a canonical project record pair validates and every identity drift is rejected', () => {
  const resources = pair();
  assert.doesNotThrow(() => validateBundleRecords(projectManifest(), resources));
  const record = parsePortableMemoryRecord(resources[0] as BackupResourceContent);
  assert.equal(record.memoryId, memoryId);

  assert.throws(
    () =>
      parsePortableMemoryRecord({
        ...(resources[0] as BackupResourceContent),
        path: 'records/bad.json',
      }),
    /Invalid portable record path/,
  );
  assert.throws(
    () => parsePortableMemoryRecord({ ...(resources[0] as BackupResourceContent), content: '42' }),
    /must be a JSON object/,
  );
  assert.throws(
    () =>
      parsePortableMemoryRecord({
        ...(resources[0] as BackupResourceContent),
        content: canonicalJsonFile({ ...record, schemaVersion: 1 }),
      }),
    (error: unknown) => isUnsupportedSchemaError(error),
  );
  assert.throws(
    () =>
      parsePortableMemoryRecord({
        ...(resources[0] as BackupResourceContent),
        content: JSON.stringify(record, null, 2),
      }),
    /not canonical JSON/,
  );
  assert.throws(
    () =>
      parsePortableMemoryRecord({
        ...(resources[0] as BackupResourceContent),
        content: canonicalJsonFile({ ...record, memoryId: 'mem_ffffffffffffffffffffffffffffffff' }),
      }),
    /identity does not match its path/,
  );
  assert.throws(
    () =>
      parsePortableMemoryRecord({
        ...(resources[0] as BackupResourceContent),
        content: canonicalJsonFile({
          ...record,
          bodyPath: `content/${namespaceId(namespace)}/mem_ffffffffffffffffffffffffffffffff.md`,
        }),
      }),
    /bodyPath is not canonical/,
  );
});

test('bundle records enforce namespace scope, roles, digests and pair completeness', () => {
  assert.throws(() => validateBundleRecords(globalManifest(), pair()), /outside the global scope/);
  const globalPair = recordPairResources('global', memoryId).map((resource) => ({
    ...resource,
    role: 'durable' as const,
    encoding: 'utf8' as const,
    bytes: resource.content.length,
    sha256: '',
  }));
  assert.throws(
    () => validateBundleRecords(projectManifest(), globalPair),
    /outside the project scope/,
  );
  assert.doesNotThrow(() => validateBundleRecords(globalManifest(), globalPair));

  const mismatchedRoles = pair();
  (mismatchedRoles[1] as BackupResourceContent).role = 'sensitive-history';
  assert.throws(
    () => validateBundleRecords(projectManifest(), mismatchedRoles),
    /pair roles differ/,
  );

  const wrongClass = pair('sensitive-history');
  assert.throws(
    () => validateBundleRecords(projectManifest(), wrongClass),
    /content class does not match its role/,
  );

  const closed = recordPairResources(namespace, memoryId, { status: 'complete' }).map(
    (resource) => ({
      ...resource,
      role: 'closed-history' as const,
      encoding: 'utf8' as const,
      bytes: resource.content.length,
      sha256: '',
    }),
  );
  assert.doesNotThrow(() => validateBundleRecords(projectManifest(), closed));

  const [metadata, body] = pair();
  const wrongBody = {
    ...(body as BackupResourceContent),
    content: renderBodyDocument('mem_ffffffffffffffffffffffffffffffff', '# 结论\n\nOther.\n'),
  };
  assert.throws(
    () => validateBundleRecords(projectManifest(), [metadata as BackupResourceContent, wrongBody]),
    /body identity does not match its metadata/,
  );

  const tampered = {
    ...(metadata as BackupResourceContent),
    content: canonicalJsonFile({
      ...parsePortableMemoryRecord(metadata as BackupResourceContent),
      title: 'Tampered',
    }),
  };
  assert.throws(
    () => validateBundleRecords(projectManifest(), [tampered, body as BackupResourceContent]),
    /content digest mismatch/,
  );

  const trailingBody = {
    ...(body as BackupResourceContent),
    content: `${(body as BackupResourceContent).content}\n`,
  };
  assert.throws(
    () =>
      validateBundleRecords(projectManifest(), [metadata as BackupResourceContent, trailingBody]),
    /body is not normalized/,
  );

  assert.throws(
    () => validateBundleRecords(projectManifest(), [metadata as BackupResourceContent]),
    /count mismatch/,
  );
  assert.throws(
    () => validateBundleRecords(projectManifest(), [body as BackupResourceContent]),
    /count mismatch/,
  );

  const otherId = 'mem_ffffffffffffffffffffffffffffffff';
  const thirdId = 'mem_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
  const otherPair = recordPairResources(namespace, otherId);
  const otherMetadata: BackupResourceContent = {
    ...otherPair[0],
    role: 'durable',
    encoding: 'utf8',
    bytes: otherPair[0].content.length,
    sha256: '',
  };
  const thirdBody: BackupResourceContent = {
    ...(body as BackupResourceContent),
    path: `content/${namespace.slice('project:'.length)}/${thirdId}.md`,
  };
  // Equal pair counts but drifted keys: the metadata without a body is named.
  assert.throws(
    () =>
      validateBundleRecords(projectManifest(), [
        metadata as BackupResourceContent,
        body as BackupResourceContent,
        otherMetadata,
        thirdBody,
      ]),
    /missing its body/,
  );
});

test('profile records validate only inside global bundles with registered dimensions', () => {
  const profile = profileRecord();
  assert.doesNotThrow(() => validateBundleRecords(globalManifest(), [profile]));
  assert.throws(
    () => validateBundleRecords(projectManifest(), [profile]),
    /only belong to a global bundle/,
  );
  assert.equal(parsePortableProfileRecord(profile).key, 'engineering.module-boundary');

  assert.throws(
    () => parsePortableProfileRecord({ ...profile, path: 'profiles/bad path.json' }),
    /Invalid portable profile path/,
  );
  assert.throws(
    () => parsePortableProfileRecord({ ...profile, content: 'null' }),
    /must be a JSON object/,
  );
  const parsed = JSON.parse(profile.content) as Record<string, unknown>;
  assert.throws(
    () =>
      parsePortableProfileRecord({
        ...profile,
        content: canonicalJsonFile({ ...parsed, schemaVersion: 1 }),
      }),
    (error: unknown) => isUnsupportedSchemaError(error),
  );
  assert.throws(
    () => parsePortableProfileRecord({ ...profile, content: JSON.stringify(parsed, null, 2) }),
    /not canonical JSON/,
  );
  assert.throws(
    () => parsePortableProfileRecord({ ...profile, path: 'profiles/personal.work-style.json' }),
    /key does not match its path/,
  );
  assert.throws(
    () =>
      parsePortableProfileRecord({
        ...profile,
        path: 'profiles/unregistered.dimension.json',
        content: canonicalJsonFile({ ...parsed, key: 'unregistered.dimension' }),
      }),
    /key does not match its path/,
  );
  assert.throws(
    () =>
      validateBundleRecords(globalManifest(), [
        { ...profile, content: canonicalJsonFile({ ...parsed, value: 'Changed' }) },
      ]),
    /profile digest mismatch/,
  );
  assert.throws(
    () => profileResourcePath('unregistered.dimension'),
    /Unregistered profile dimension/,
  );
  assert.equal(profileResourcePath('personal.work-style'), 'profiles/personal.work-style.json');
});

test('deletion controls enforce canonical order, digest, identity and scope', () => {
  const file = controlsFile();
  const resource = controlsResource(file);
  assert.doesNotThrow(() => validateBundleRecords(projectManifest(), [resource]));
  assert.equal(parseDeletionControls(resource).controls.length, 1);

  assert.throws(
    () => parseDeletionControls({ ...resource, path: 'control/other.json' }),
    /Invalid deletion controls path/,
  );
  assert.throws(
    () => parseDeletionControls({ ...resource, content: '42' }),
    /must be a JSON object/,
  );
  assert.throws(
    () =>
      parseDeletionControls({
        ...resource,
        content: canonicalJsonFile({ ...file, schemaVersion: 1 }),
      }),
    (error: unknown) => isUnsupportedSchemaError(error),
  );
  assert.throws(
    () => parseDeletionControls({ ...resource, content: JSON.stringify(file, null, 2) }),
    /not canonical JSON/,
  );
  assert.throws(
    () =>
      parseDeletionControls({
        ...resource,
        content: canonicalJsonFile({ ...file, controlDigest: `sha256:${'b'.repeat(64)}` }),
      }),
    /digest mismatch/,
  );
  const reversed = controlsFile({
    controls: [
      {
        namespace,
        memoryId: 'mem_ffffffffffffffffffffffffffffffff',
        typedIdentity: { type: 'finding', kind: 'distilled' },
        contentDigest: `sha256:${'a'.repeat(64)}`,
        deletedAt: '2026-11-29T00:00:00.000Z',
      },
      ...file.controls,
    ],
  });
  assert.throws(() => parseDeletionControls(controlsResource(reversed)), /not canonically ordered/);
  const duplicate = controlsFile({ controls: [...file.controls, ...file.controls] });
  assert.throws(
    () => parseDeletionControls(controlsResource(duplicate)),
    /Duplicate deletion control identity/,
  );
  assert.throws(
    () => validateBundleRecords(projectManifest(), [resource, resource]),
    /at most one deletion-controls file/,
  );
  const globalControl = controlsFile({
    controls: file.controls.map((control) => ({ ...control, namespace: 'global' as const })),
  });
  assert.throws(
    () => validateBundleRecords(projectManifest(), [controlsResource(globalControl)]),
    /outside the project scope/,
  );
});

test('transfer briefs and closed task history accept only their current schemas', () => {
  const brief = (format: string, schemaVersion: number): BackupResourceContent => ({
    path: 'transfer/brief.json',
    role: 'transfer-brief',
    encoding: 'utf8',
    bytes: 0,
    sha256: '',
    content: JSON.stringify({ format, schemaVersion }),
  });
  assert.doesNotThrow(() => validateTransferBriefResource(brief('kyrbis-task-transfer', 2)));
  assert.doesNotThrow(() => validateTransferBriefResource(brief('kyrbis-closed-task-history', 2)));
  assert.doesNotThrow(() => validateTransferBriefResource(brief('kyrbis-handoff-transfer', 1)));
  assert.throws(
    () => validateTransferBriefResource(brief('kyrbis-task-transfer', 1)),
    (error: unknown) => isUnsupportedSchemaError(error),
  );
  assert.throws(
    () => validateTransferBriefResource(brief('kyrbis-handoff-transfer', 2)),
    (error: unknown) => isUnsupportedSchemaError(error),
  );
  assert.throws(
    () => validateTransferBriefResource(brief('unknown', 2)),
    /Unknown backup transfer brief format/,
  );
  assert.throws(
    () => validateTransferBriefResource({ ...brief('kyrbis-task-transfer', 2), content: 'null' }),
    /must be a JSON object/,
  );

  const closedHistory: BackupResourceContent = {
    path: '_archive/2026/11/closed-tasks/task.json',
    role: 'closed-history',
    encoding: 'utf8',
    bytes: 0,
    sha256: '',
    content: JSON.stringify({ format: 'kyrbis-closed-task-history', schemaVersion: 2 }),
  };
  assert.doesNotThrow(() => validateBundleRecords(projectManifest(), [closedHistory]));
});

test('portable resource paths and role matching stay fail-closed', () => {
  assert.doesNotThrow(() =>
    portableResourcePath('records/global/mem_0123456789abcdef0123456789abcdef.json'),
  );
  for (const path of ['/absolute', 'a\\b', 'a/../b', 'con', 'a'.repeat(256)]) {
    assert.throws(() => portableResourcePath(path), /Invalid backup resource path/, path);
  }
  assert.equal(resourceRoleMatches(deletionControlsPath, 'deletion-controls'), true);
  assert.equal(resourceRoleMatches('profiles/personal.work-style.json', 'profile'), true);
  assert.equal(resourceRoleMatches('transfer/brief.json', 'transfer-brief'), true);
  assert.equal(resourceRoleMatches('_archive/2026/11/closed-tasks/t.json', 'closed-history'), true);
  assert.equal(resourceRoleMatches('sessions/2026/11/29/h.md', 'sensitive-history'), false);
  assert.equal(recordContentClass({ kind: 'distilled', status: 'active' }), 'durable');
  assert.equal(recordContentClass({ kind: 'distilled', status: 'archived' }), 'closed-history');
  assert.equal(recordContentClass({ kind: 'working', status: 'active' }), 'sensitive-history');
});
