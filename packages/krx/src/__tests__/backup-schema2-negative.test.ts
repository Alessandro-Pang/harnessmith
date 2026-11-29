import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { describe, expect, test } from 'vitest';
import { inspectProjectBackup } from '../lib/backup/bundle/backup-contract.js';
import { readGitBackupState } from '../lib/backup/git/git-backup-store.js';
import { syncStagingDir } from '../lib/backup/sync/sync-contract.js';
import { readSyncStagedProposal } from '../lib/backup/sync/sync-staging.js';
import { centralProjectTaskRoot } from '../lib/memory/project/central-store.js';
import {
  backupRegistryRoot,
  readProjectBinding,
} from '../lib/memory/project/project-registry-files.js';
import { canonicalJsonFile } from '../lib/memory/storage/canonical-json.js';
import {
  bundleFromStorage,
  recordPairResources,
  seedStorageFinding,
  syncFixture,
  writeSyncBundle,
} from './helpers/backup-sync.js';

describe('schema 2 rejects old artifact versions stably', () => {
  test('a schema 1 record inside a schema 2 manifest is unsupported-schema', () => {
    const { root } = syncFixture();
    const pair = recordPairResources('global', 'mem_0123456789abcdef0123456789abcdef');
    const metadata = JSON.parse(pair[0].content);
    metadata.schemaVersion = 1;
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, [{ ...pair[0], content: canonicalJsonFile(metadata) }, pair[1]], {
      scope: 'global',
    });
    expect(() => inspectProjectBackup(bundleRoot)).toThrow(UnsupportedSchemaError);
  });

  test('a schema 1 profile record is unsupported-schema', () => {
    const { root } = syncFixture();
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(
      bundleRoot,
      [
        {
          path: 'profiles/communication.language.json',
          content: canonicalJsonFile({
            schemaVersion: 1,
            key: 'communication.language',
            value: 'x',
          }),
          role: 'profile',
        },
      ],
      { scope: 'global', includeProfile: true },
    );
    expect(() => inspectProjectBackup(bundleRoot)).toThrow(UnsupportedSchemaError);
  });

  test('a schema 1 deletion-controls file is unsupported-schema', () => {
    const { root } = syncFixture();
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(
      bundleRoot,
      [
        {
          path: 'control/deletions.json',
          content: canonicalJsonFile({ schemaVersion: 1, kind: 'deletion-controls', controls: [] }),
          role: 'deletion-controls',
        },
      ],
      { scope: 'global' },
    );
    expect(() => inspectProjectBackup(bundleRoot)).toThrow(UnsupportedSchemaError);
  });

  test('a schema 1 staged sync proposal is unsupported-schema', () => {
    const { runtime } = syncFixture();
    const proposalId = `sha256:${'a'.repeat(64)}`;
    const dir = syncStagingDir(runtime.stateRoot, proposalId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'proposal.json'),
      `${JSON.stringify({ schemaVersion: 1, action: 'sync', proposalId }, null, 2)}\n`,
    );
    expect(() => readSyncStagedProposal(runtime.stateRoot, proposalId)).toThrow(
      UnsupportedSchemaError,
    );
  });

  test('a schema 1 Git backup state is unsupported-schema', () => {
    const { runtime } = syncFixture();
    const projectId = 'prj_00000000-0000-0000-0000-000000000000';
    const path = join(backupRegistryRoot(runtime.stateRoot), 'git', `${projectId}.json`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      `${JSON.stringify({ schemaVersion: 1, provider: 'git', projectId }, null, 2)}\n`,
    );
    expect(() => readGitBackupState(runtime.stateRoot, projectId)).toThrow(UnsupportedSchemaError);
  });
});

describe('sensitive history only travels as schema 2 metadata/body pairs', () => {
  test('bare legacy Markdown sensitive resources are rejected at inspection', () => {
    const { root } = syncFixture();
    const rawPaths = [
      'inputs/2026/11/29/user-input.md',
      'sessions/2026/11/29/session.md',
      'evidence/2026/11/29/proof.md',
      '_archive/2026/11/imports/inputs/2026/11/29/old.md',
    ];
    for (const [index, path] of rawPaths.entries()) {
      const bundleRoot = join(root, `raw-sensitive-${index}`);
      writeSyncBundle(bundleRoot, [
        {
          path,
          content: '---\ntype: user-input\n---\n\nOld sensitive body.\n',
          role: 'sensitive-history',
        },
      ]);
      expect(() => inspectProjectBackup(bundleRoot)).toThrow(/role does not match its path/);
    }
  });

  test('full export never archives raw Task-root history files', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    seedStorageFinding(
      runtime,
      sourceRoot,
      { kind: 'input', type: 'input', title: 'Sensitive input' },
      '# 结论\n\nSensitive schema 2 body.\n',
    );
    const binding = readProjectBinding(runtime.stateRoot, sourceRoot);
    if (!binding) throw new Error('Expected a project binding');
    const taskRoot = centralProjectTaskRoot(runtime, binding.projectId);
    // Raw legacy files a file-based Task root might still carry: none of them
    // may enter the bundle, even with full + explicit sensitive consent.
    const rawFiles = [
      'inputs/2026/11/29/raw-input.md',
      'evidence/2026/11/29/raw-evidence.md',
      '_archive/2026/11/imports/sessions/2026/11/29/raw-session.md',
    ];
    for (const file of rawFiles) {
      const path = join(taskRoot, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '---\ntype: user-input\n---\n\nRaw legacy body.\n');
    }
    const manifest = bundleFromStorage(runtime, sourceRoot, join(root, 'full'), {
      profile: 'full',
      includeSensitive: true,
    });
    const sensitive = manifest.resources.filter(
      (resource) => resource.role === 'sensitive-history',
    );
    expect(sensitive.length).toBeGreaterThan(0);
    for (const resource of sensitive) {
      expect(resource.path).toMatch(/^(records|content)\//);
    }
    for (const file of rawFiles) {
      expect(manifest.resources.some((resource) => resource.path === file)).toBe(false);
    }
    expect(() => inspectProjectBackup(join(root, 'full'))).not.toThrow();
  });
});
