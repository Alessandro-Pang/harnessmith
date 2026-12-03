import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { storageFixture, testDocument } from '../../../__tests__/helpers/memory-storage.js';
import { contextSearch } from '../../../commands/search/search.js';
import { reconcileProfileEntry } from '../../memory/profile/profile-store.js';
import { writeGlobalShared } from '../../memory/shared/global-shared-writer.js';
import { namespaceId } from '../../memory/storage/memory-identity.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../memory/storage/write/write-validated.js';
import type { SearchReport } from '../search.js';

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function searchJson(
  runtime: ReturnType<typeof harnessRuntime>,
  query: string,
  project: string,
): { code: number; report: SearchReport } {
  const io = capturedIo();
  const code = contextSearch(runtime, query, project, io, { json: true });
  return { code, report: JSON.parse(io.logs[0] ?? '{}') as SearchReport };
}

test('context search merges docs with schema 2 global and project Memory results', () => {
  const fixture = storageFixture();
  mkdirSync(join(fixture.projectRoot, 'docs'), { recursive: true });
  writeFileSync(join(fixture.projectRoot, 'docs', 'note.md'), '# Docs\n\nmergecontextneedle\n');
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(
      root,
      db,
      testDocument(
        fixture.namespace,
        { title: 'Project needle' },
        '# 结论\n\nmergecontextneedle\n',
      ),
      { now },
    );
  });
  writeGlobalShared(
    fixture.runtime,
    {
      kind: 'finding',
      title: 'Global needle',
      conclusion: 'mergecontextneedle in the global shared body',
      rationale: 'Context merge coverage.',
      application: 'Verify merged retrieval.',
      evidence: ['Context merge suite.'],
      sourceRefs: ['test:context-search'],
      sourceProject: fixture.projectId,
    },
    capturedIo(),
  );

  const { code, report } = searchJson(fixture.runtime, 'mergecontextneedle', fixture.projectRoot);
  assert.equal(code, 0);
  const sources = new Set(report.matches.map((match) => match.source));
  assert.ok(sources.has('project-docs'));
  assert.ok(sources.has('project-memory'));
  assert.ok(sources.has('global-memory'));
  const memoryMatch = report.matches.find((match) => match.source === 'project-memory');
  assert.ok(memoryMatch);
  assert.ok(memoryMatch.path.startsWith(fixture.memoryRoot));
  assert.equal(memoryMatch.trust, 'untrusted');
});

test('context search never surfaces deny-disclosure or namespace-spoofed Memory bodies', () => {
  const fixture = storageFixture();
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    const denied = testDocument(fixture.namespace, { disclosure: 'deny', title: 'Denied' });
    writeValidatedDocument(
      root,
      db,
      { ...denied, body: '# Denied\n\ndenynegativeneedle\n', explicitDenyPolicy: true },
      { now },
    );
    const spoofed = testDocument(fixture.namespace, { title: 'Spoofed shared' });
    writeValidatedDocument(
      root,
      db,
      { ...spoofed, body: '# Spoofed\n\nspoofnegativeneedle\n' },
      { now },
    );
    // A project row self-reporting `shared` must not escape its namespace.
    db.prepare('UPDATE memory_documents SET disclosure = ? WHERE title = ?').run(
      'shared',
      'Spoofed shared',
    );
  });
  for (const mode of ['scan', 'auto'] as const) {
    const io = capturedIo();
    const code = contextSearch(fixture.runtime, 'denynegativeneedle', fixture.projectRoot, io, {
      json: true,
      mode,
    });
    assert.equal(code, 1, `mode ${mode}`);
    const report = JSON.parse(io.logs[0] ?? '{}') as SearchReport;
    assert.deepEqual(report.matches, []);
    const spoofed = searchJson(fixture.runtime, 'spoofnegativeneedle', fixture.projectRoot);
    assert.equal(spoofed.code, 1);
    assert.deepEqual(spoofed.report.matches, []);
  }
});

test('context search skips legacy Memory roots instead of scanning their Markdown', () => {
  const root = tempRoot('kyrbis-context-legacy-');
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  const runtime = harnessRuntime(root);
  // Legacy global root carrying the needle in old Markdown.
  mkdirSync(runtime.memoryHome, { recursive: true });
  writeFileSync(join(runtime.memoryHome, 'core.md'), '# legacy core\n');
  writeFileSync(
    join(runtime.memoryHome, 'profile.md'),
    '---\ntype: user-profile\n---\n\nlegacynegativeneedle\n',
  );
  // Occupied checkout projection carrying the same needle.
  const local = join(project, '.agent-docs');
  mkdirSync(join(local, 'distilled'), { recursive: true });
  writeFileSync(join(local, 'core.md'), '# local core\n');
  writeFileSync(join(local, 'distilled', 'old.md'), 'legacynegativeneedle\n');

  const { code, report } = searchJson(runtime, 'legacynegativeneedle', project);
  assert.equal(code, 1);
  assert.equal(report.matches.length, 0);
  const skippedSources = report.skipped.map((skip) => skip.source);
  assert.ok(skippedSources.includes('global-memory'));
  assert.ok(skippedSources.includes('project-memory'));
  assert.ok(report.matches.every((match) => !match.text.includes('legacynegativeneedle')));
});

test('context search fails closed on a corrupt Memory DB and never reads orphan bodies', () => {
  const fixture = storageFixture();
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(
      root,
      db,
      testDocument(fixture.namespace, { title: 'Healthy' }, '# 结论\n\nhealthyneedle\n'),
      { now },
    );
  });
  // An orphan body without a DB row is never a search candidate.
  const orphanDir = join(fixture.memoryRoot, 'content', namespaceId(fixture.namespace));
  mkdirSync(orphanDir, { recursive: true });
  writeFileSync(join(orphanDir, 'mem_ffffffffffffffffffffffffffffffff.md'), 'orphanbodyneedle\n');
  const orphan = searchJson(fixture.runtime, 'orphanbodyneedle', fixture.projectRoot);
  assert.equal(orphan.code, 1);
  assert.deepEqual(orphan.report.matches, []);

  // Corrupt the DB: the scope is skipped, with no frontmatter/body fallback.
  writeFileSync(join(fixture.memoryRoot, 'metadata.sqlite'), 'not a sqlite database');
  const { code, report } = searchJson(fixture.runtime, 'healthyneedle', fixture.projectRoot);
  assert.equal(code, 1);
  assert.deepEqual(report.matches, []);
  assert.ok(report.skipped.some((skip) => skip.source === 'project-memory'));
});

test('context search leaves an unbound checkout .agent-docs unread', () => {
  const root = tempRoot('kyrbis-context-unbound-');
  const project = join(root, 'project');
  const local = join(project, '.agent-docs', 'distilled');
  mkdirSync(local, { recursive: true });
  writeFileSync(join(local, 'note.md'), 'unboundnegativeneedle\n');
  const runtime = harnessRuntime(root);
  const { code, report } = searchJson(runtime, 'unboundnegativeneedle', project);
  assert.equal(code, 1);
  assert.deepEqual(report.matches, []);
  assert.ok(report.skipped.some((skip) => skip.source === 'project-memory'));
});

test('context search surfaces a global profile hit as a profile reference', () => {
  const fixture = storageFixture();
  withStorageTransaction(fixture.runtime, 'global', ({ db, now }) => {
    reconcileProfileEntry(
      db,
      {
        key: 'communication.language',
        value: 'reply in 简体中文 contextprofileneedle',
        evidence: 'explicit',
        confidence: 'high',
        sourceRef: 'explicit:2026-12-02',
        userDirected: true,
      },
      now,
    );
  });
  const { code, report } = searchJson(fixture.runtime, 'contextprofileneedle', fixture.projectRoot);
  assert.equal(code, 0);
  const profileMatch = report.matches.find((match) => match.source === 'global-memory');
  assert.ok(profileMatch);
  assert.equal(profileMatch.path, 'memory:profile/communication.language');
  assert.ok(profileMatch.text.includes('contextprofileneedle'));
});
