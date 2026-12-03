import assert from 'node:assert/strict';
import { test } from 'vitest';
import { capturedIo } from '../../../__tests__/helpers/harness.js';
import { globalStorageFixture, storageFixture } from '../../../__tests__/helpers/memory-storage.js';
import { reconcileProfileEntry } from '../../memory/profile/profile-store.js';
import { writeGlobalShared } from '../../memory/shared/global-shared-writer.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import { searchMemoryStorage } from '../memory-search.js';

function seedProfile(
  runtime: ReturnType<typeof globalStorageFixture>['runtime'],
  key: string,
  value: string,
  overrides: { evidence?: 'explicit' | 'observed'; confidence?: 'high' | 'medium' } = {},
): void {
  withStorageTransaction(runtime, 'global', ({ db, now }) => {
    const result = reconcileProfileEntry(
      db,
      {
        key,
        value,
        evidence: overrides.evidence ?? 'explicit',
        confidence: overrides.confidence ?? 'high',
        sourceRef: 'explicit:2026-12-02',
        userDirected: true,
      },
      now,
    );
    assert.ok(result.action === 'created' || result.action === 'updated');
  });
}

test('global search recalls a profile-only preference with profile identity and provenance', () => {
  const fixture = globalStorageFixture();
  seedProfile(fixture.runtime, 'communication.language', 'prefer简体中文 replies profilemarker');
  const report = searchMemoryStorage(fixture.runtime, 'global', 'profilemarker', { mode: 'scan' });
  assert.equal(report.matches.length, 1);
  const match = report.matches[0];
  assert.equal(match?.entryKind, 'profile');
  assert.equal(match?.profileKey, 'communication.language');
  assert.equal(match?.namespace, 'global');
  assert.equal(match?.sourceRef, 'explicit:2026-12-02');
  assert.equal(match?.evidence, 'explicit');
  assert.equal(match?.confidence, 'high');
  assert.ok(match?.text.includes('profilemarker'));
  assert.equal(match?.injectable, false);
  assert.equal(report.candidates, 1);
  assert.deepEqual(report.injectableMemoryIds, []);
});

test('global search returns both documents and profile entries together', () => {
  const fixture = globalStorageFixture();
  seedProfile(fixture.runtime, 'engineering.library-preference', 'use got for http sharedmarker');
  writeGlobalShared(
    fixture.runtime,
    {
      kind: 'finding',
      title: 'Shared finding',
      conclusion: 'sharedmarker document conclusion',
      rationale: 'rationale',
      application: 'application',
      evidence: ['fixture'],
      sourceRefs: ['session:shared'],
      sourceProject: 'fixture',
    },
    capturedIo(),
  );
  const report = searchMemoryStorage(fixture.runtime, 'global', 'sharedmarker', { mode: 'scan' });
  assert.equal(report.matches.length, 2);
  const kinds = report.matches.map((match) => match.entryKind).sort();
  assert.deepEqual(kinds, ['document', 'profile']);
  assert.equal(report.candidates, 2);
  const document = report.matches.find((match) => match.entryKind === 'document');
  assert.equal(document?.namespace, 'global:shared');
  assert.ok(document?.memoryId);
});

test('project search never sees global profile entries in any mode', () => {
  const project = storageFixture();
  seedProfile(project.runtime, 'communication.language', 'global only profilemarker');
  for (const mode of ['scan', 'auto', 'fulltext'] as const) {
    if (mode === 'fulltext') {
      searchMemoryStorage(project.runtime, project.projectRoot, 'profilemarker', {
        refreshIndex: true,
      });
    }
    const report = searchMemoryStorage(project.runtime, project.projectRoot, 'profilemarker', {
      mode,
    });
    assert.equal(report.matches.length, 0, `mode ${mode}`);
    assert.ok(
      report.matches.every((match) => match.entryKind !== 'profile'),
      `mode ${mode}`,
    );
  }
});

test('scan, auto and fulltext agree on profile matches after an explicit refresh', () => {
  const fixture = globalStorageFixture();
  seedProfile(
    fixture.runtime,
    'communication.conclusion-first',
    'lead with the conclusion markerx',
  );
  const scan = searchMemoryStorage(fixture.runtime, 'global', 'markerx', { mode: 'scan' });
  const refreshed = searchMemoryStorage(fixture.runtime, 'global', 'markerx', {
    refreshIndex: true,
  });
  const fulltext = searchMemoryStorage(fixture.runtime, 'global', 'markerx', { mode: 'fulltext' });
  const auto = searchMemoryStorage(fixture.runtime, 'global', 'markerx');
  for (const report of [scan, refreshed, fulltext, auto]) {
    assert.equal(report.matches.length, 1);
    assert.equal(report.matches[0]?.entryKind, 'profile');
    assert.equal(report.matches[0]?.profileKey, 'communication.conclusion-first');
  }
  assert.equal(refreshed.retrieval.usedMode, 'fulltext');
  assert.equal(fulltext.retrieval.usedMode, 'fulltext');
  assert.equal(scan.retrieval.usedMode, 'scan');
});

test('a query matching no profile value or key returns zero matches but counts candidates', () => {
  const fixture = globalStorageFixture();
  seedProfile(fixture.runtime, 'communication.language', 'prefer简体中文 replies');
  for (const mode of ['scan', 'fulltext'] as const) {
    if (mode === 'fulltext') {
      searchMemoryStorage(fixture.runtime, 'global', 'zzz-nothing', { refreshIndex: true });
    }
    const report = searchMemoryStorage(fixture.runtime, 'global', 'zzz-nothing', { mode });
    assert.equal(report.matches.length, 0, `mode ${mode}`);
    assert.equal(report.candidates, 1, `mode ${mode}`);
  }
});

test('profile matches expose verification semantics from evidence and confidence', () => {
  const fixture = globalStorageFixture();
  seedProfile(fixture.runtime, 'communication.language', 'authoritative verifymarker');
  const fresh = searchMemoryStorage(fixture.runtime, 'global', 'verifymarker', { mode: 'scan' });
  assert.equal(fresh.matches[0]?.state, 'fresh');
  assert.equal(fresh.matches[0]?.requiresReverification, false);
});

test('profile key text is searchable and matchedFields names the hit field', () => {
  const fixture = globalStorageFixture();
  seedProfile(fixture.runtime, 'engineering.module-boundary', 'split files by responsibility');
  const report = searchMemoryStorage(fixture.runtime, 'global', 'module-boundary', {
    mode: 'scan',
  });
  assert.equal(report.matches.length, 1);
  assert.equal(report.matches[0]?.profileKey, 'engineering.module-boundary');
  assert.ok(report.matches[0]?.matchedFields?.includes('key'));
});
