import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { exportGlobalBackup, exportProjectBackup } from '../lib/backup/bundle/backup-export.js';
import { selectStorageBackupResources } from '../lib/backup/bundle/backup-selection.js';
import { reconcileProfileEntry } from '../lib/memory/profile/profile-store.js';
import { centralProjectMemoryRoot } from '../lib/memory/project/central-store.js';
import { readProjectBinding } from '../lib/memory/project/project-registry-files.js';
import { writeGlobalShared } from '../lib/memory/shared/global-shared-writer.js';
import { openStorageDb } from '../lib/memory/storage/storage-db.js';
import { withStorageTransaction } from '../lib/memory/storage/storage-transaction.js';
import { seedStorageFinding, syncFixture } from './helpers/backup-sync.js';
import { globalStorageFixture } from './helpers/memory-storage.js';

describe('schema 2 storage selection', () => {
  test('classifies distilled records by status and hides sensitive history unless full', () => {
    const { runtime, sourceRoot } = syncFixture();
    seedStorageFinding(runtime, sourceRoot, { title: 'Active finding' });
    seedStorageFinding(runtime, sourceRoot, { status: 'superseded', title: 'Closed finding' });
    seedStorageFinding(
      runtime,
      sourceRoot,
      { kind: 'input', type: 'input', title: 'Sensitive input' },
      '# 结论\n\nSensitive.\n',
    );
    const bound = readProjectBinding(runtime.stateRoot, sourceRoot);
    if (!bound) throw new Error('Expected binding');
    const memoryRoot = centralProjectMemoryRoot(runtime, bound.projectId);
    const db = openStorageDb(memoryRoot, { readOnly: true });
    try {
      const durable = selectStorageBackupResources(
        db,
        memoryRoot,
        'project',
        bound.projectId,
        'durable',
        false,
      );
      expect(durable.some((resource) => resource.role === 'durable')).toBe(true);
      expect(durable.some((resource) => resource.role === 'closed-history')).toBe(true);
      expect(durable.some((resource) => resource.role === 'sensitive-history')).toBe(false);
      const full = selectStorageBackupResources(
        db,
        memoryRoot,
        'project',
        bound.projectId,
        'full',
        false,
      );
      expect(full.some((resource) => resource.role === 'sensitive-history')).toBe(true);
    } finally {
      db.close();
    }
  });

  test('project selection never reads global namespaces', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot);
    // Seed a global shared finding into the same device's global root.
    writeGlobalShared(
      runtime,
      {
        kind: 'finding',
        title: 'Global lesson',
        conclusion: 'Global content stays out of project bundles.',
        rationale: 'Scope isolation.',
        application: 'Select by namespace.',
        evidence: ['Selection suite.'],
        sourceRefs: ['docs/design/final.md'],
        sourceProject: 'prj_source',
      },
      { log() {}, error() {} },
    );
    const manifest = exportProjectBackup({
      runtime,
      projectRoot: sourceRoot,
      output: join(root, 'bundle'),
    });
    expect(manifest.resources.some((resource) => resource.path.includes('global'))).toBe(false);
  });

  test('global selection requires explicit profile opt-in and separates shared findings', () => {
    const { runtime, root } = globalStorageFixture();
    writeGlobalShared(
      runtime,
      {
        kind: 'experience',
        title: 'Shared experience',
        conclusion: 'Shared experience content.',
        evidence: ['Global suite.'],
        sourceRefs: ['docs/design/final.md'],
        sourceProject: 'prj_source',
      },
      { log() {}, error() {} },
    );
    withStorageTransaction(runtime, 'global', ({ db, now }) =>
      reconcileProfileEntry(
        db,
        {
          key: 'engineering.testing-habit',
          value: 'Run targeted tests first',
          evidence: 'explicit',
          confidence: 'high',
          sourceRef: 'test:selection',
        },
        now,
      ),
    );
    const withoutProfile = exportGlobalBackup({ runtime, output: join(root, 'no-profile') });
    expect(withoutProfile.resources.some((resource) => resource.role === 'profile')).toBe(false);
    expect(
      withoutProfile.resources.some((resource) =>
        resource.path.startsWith('records/global-shared/'),
      ),
    ).toBe(true);
    const withProfile = exportGlobalBackup({
      runtime,
      output: join(root, 'with-profile'),
      includeProfile: true,
    });
    expect(
      withProfile.resources.some(
        (resource) => resource.path === 'profiles/engineering.testing-habit.json',
      ),
    ).toBe(true);
  });
});
