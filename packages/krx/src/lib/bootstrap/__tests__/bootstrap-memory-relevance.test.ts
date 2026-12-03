import assert from 'node:assert/strict';
import { test } from 'vitest';
import { capturedIo, elementAt } from '../../../__tests__/helpers/harness.js';
import { storageFixture, testDocument } from '../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../cli.js';
import { bootstrapProject } from '../../../commands/bootstrap/bootstrap.js';
import { projectMemorySnapshot } from '../../memory/project/project-memory-snapshot.js';
import type { RelevanceContext } from '../../memory/storage/storage-query.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../memory/storage/write/write-validated.js';
import { projectSnapshot } from '../../workspace/project-snapshot.js';
import { readBootstrapMemory } from '../bootstrap-memory.js';
import { recommendedBootstrapReads } from '../bootstrap-recommendations.js';

/**
 * Bootstrap automatic injection must apply the relevance contract before Core
 * recommendations: an explicit context (paths/workstreams/sessions) filters
 * restricted documents, unrestricted documents always pass, and `deny`
 * disclosure never surfaces regardless of context.
 */

function seedRelevant(
  fixture: ReturnType<typeof storageFixture>,
  relevance: { paths?: string[]; workstreams?: string[]; sessions?: string[] },
  overrides: Parameters<typeof testDocument>[1] = {},
): string {
  const input = testDocument(fixture.namespace, {
    relevance: {
      paths: relevance.paths ?? [],
      workstreams: relevance.workstreams ?? [],
      sessions: relevance.sessions ?? [],
    },
    ...overrides,
  });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, input, { now });
  });
  return `memory:${input.metadata.bodyPath.replace(/\.md$/, '')}`;
}

function readWith(fixture: ReturnType<typeof storageFixture>, relevance?: RelevanceContext) {
  const snapshot = projectSnapshot(fixture.projectRoot, {
    runtime: fixture.runtime,
    memorySnapshot: projectMemorySnapshot,
  });
  const reasons: string[] = [];
  const read = readBootstrapMemory(fixture.runtime, snapshot, reasons, relevance);
  const recommendations = recommendedBootstrapReads(snapshot.memory.root, read, reasons, 32);
  return { read, reasons, recommendations };
}

test('path relevance filters bootstrap metadata and Core recommendations', () => {
  const fixture = storageFixture();
  const restricted = seedRelevant(fixture, { paths: ['packages/krx'] });
  const unrestricted = seedRelevant(fixture, {});

  const miss = readWith(fixture, { paths: ['packages/cli'] });
  assert.ok(
    !miss.read.metadata.some((entry) => entry.path.includes(restricted.slice('memory:'.length))),
  );
  assert.ok(!miss.read.core?.references.includes(restricted));
  assert.ok(
    !miss.recommendations.recommendations.some(({ reference }) => reference === restricted),
  );
  assert.ok(miss.read.core?.references.includes(unrestricted));
  assert.ok(miss.reasons.some((reason) => /relevance/i.test(reason)));

  // A context path inside the declared row path prefix still matches.
  const hit = readWith(fixture, { paths: ['packages/krx/src/lib'] });
  assert.ok(hit.read.core?.references.includes(restricted));
  assert.ok(hit.recommendations.recommendations.some(({ reference }) => reference === restricted));
});

test('workstream relevance filters bootstrap injection', () => {
  const fixture = storageFixture();
  const restricted = seedRelevant(fixture, { workstreams: ['ws-alpha'] });
  const miss = readWith(fixture, { workstreams: ['ws-beta'] });
  assert.ok(!miss.read.core?.references.includes(restricted));
  assert.ok(
    !miss.recommendations.recommendations.some(({ reference }) => reference === restricted),
  );
  const hit = readWith(fixture, { workstreams: ['ws-alpha'] });
  assert.ok(hit.read.core?.references.includes(restricted));
});

test('session relevance filters bootstrap injection', () => {
  const fixture = storageFixture();
  const restricted = seedRelevant(fixture, { sessions: ['ses-1'] });
  const miss = readWith(fixture, { sessions: ['ses-2'] });
  assert.ok(!miss.read.core?.references.includes(restricted));
  const hit = readWith(fixture, { sessions: ['ses-1'] });
  assert.ok(hit.read.core?.references.includes(restricted));
});

test('deny disclosure never surfaces in bootstrap regardless of context', () => {
  const fixture = storageFixture();
  const input = testDocument(fixture.namespace, { disclosure: 'deny', title: 'Denied finding' });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, { ...input, explicitDenyPolicy: true }, { now });
  });
  const reference = `memory:${input.metadata.bodyPath.replace(/\.md$/, '')}`;
  for (const context of [undefined, {}, { paths: ['packages/krx'] }]) {
    const { read, recommendations } = readWith(fixture, context);
    assert.equal(read.state, 'valid');
    assert.ok(!read.metadata.some((entry) => entry.title === 'Denied finding'));
    assert.ok(!read.core?.references.includes(reference));
    assert.ok(!recommendations.recommendations.some(({ reference: ref }) => ref === reference));
  }
});

test('without an explicit context restricted documents are not auto-injected', () => {
  const fixture = storageFixture();
  const restricted = seedRelevant(fixture, { workstreams: ['ws-alpha'] });
  const unrestricted = seedRelevant(fixture, {});
  const { read } = readWith(fixture);
  assert.ok(!read.core?.references.includes(restricted));
  assert.ok(read.core?.references.includes(unrestricted));
});

test('bootstrapProject and the CLI forward the explicit relevance context', () => {
  const fixture = storageFixture();
  const restricted = seedRelevant(fixture, { workstreams: ['ws-alpha'] });
  const report = bootstrapProject(
    fixture.runtime,
    fixture.projectRoot,
    { json: true, relevance: { workstreams: ['ws-beta'] } },
    capturedIo(),
  );
  assert.ok(!report.memoryRecommendations.some(({ reference }) => reference === restricted));

  const io = capturedIo();
  assert.equal(
    runCli(['bootstrap', '--project', fixture.projectRoot, '--json', '--workstream', 'ws-beta'], {
      runtime: fixture.runtime,
      io,
    }),
    0,
  );
  const cliReport = JSON.parse(elementAt(io.logs, 0));
  assert.ok(
    !cliReport.memoryRecommendations.some(
      ({ reference }: { reference: string }) => reference === restricted,
    ),
  );
});
