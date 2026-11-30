import assert from 'node:assert/strict';
import { test } from 'vitest';
import { capturedIo, elementAt } from '../../../../__tests__/helpers/harness.js';
import { storageFixture, testDocument } from '../../../../__tests__/helpers/memory-storage.js';
import { curateMemory } from '../../../../commands/memory/memory-curation.js';
import { initTask } from '../../../../commands/task/task.js';
import { memoryCuration } from '../../../../program/memory/memory-curation-apply.js';
import { readDocumentRow } from '../../storage/storage-rows.js';
import { withStorageRead, withStorageTransaction } from '../../storage/storage-transaction.js';
import { writeValidatedDocument } from '../../storage/write/write-validated.js';

function writeDoc(
  fixture: ReturnType<typeof storageFixture>,
  overrides: Parameters<typeof testDocument>[1],
): string {
  const input = testDocument(fixture.namespace, overrides);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  return input.metadata.memoryId;
}

test('curation reports proposal-first candidates from the schema 2 store', () => {
  const fixture = storageFixture();
  const { runtime, projectRoot: project } = fixture;
  initTask(
    runtime,
    { project, id: 'curate-task', objective: 'Curate', acceptance: ['Proof'] },
    capturedIo(),
  );
  const finding = writeDoc(fixture, {
    type: 'finding',
    kind: 'distilled',
    status: 'active',
    title: 'Durable finding',
    sourceRefs: ['task:curate-task', 'docs/contract.md'],
  });
  const input = writeDoc(fixture, {
    type: 'input',
    kind: 'input',
    status: 'active',
    retention: 'workstream',
    title: 'Workstream input',
    sourceRefs: ['task:curate-task'],
    relevance: { paths: [], workstreams: ['curate-task'], sessions: [] },
  });

  const report = curateMemory(
    runtime,
    project,
    { task: 'curate-task', outcome: 'workstream-complete', json: true },
    capturedIo(),
  );
  assert.equal(report.mode, 'proposal-only');
  assert.equal(report.result, 'candidates');
  assert.ok(report.promoteCandidates.some((p) => p.reference === `memory:${finding}`));
  assert.ok(report.supersedeCandidates.some((p) => p.reference === `memory:${finding}`));
  assert.ok(report.closeCandidates.some((p) => p.reference === `memory:${input}`));
  // Proposal-only: nothing was mutated.
  assert.equal(
    withStorageRead(runtime, project, (db) => readDocumentRow(db, input)?.status),
    'active',
  );
});

test('curation apply runs the typed schema 2 close lifecycle and re-verifies', () => {
  const fixture = storageFixture();
  const { runtime, projectRoot: project } = fixture;
  initTask(
    runtime,
    { project, id: 'curate-task', objective: 'Curate', acceptance: ['Proof'] },
    capturedIo(),
  );
  const input = writeDoc(fixture, {
    type: 'input',
    kind: 'input',
    status: 'active',
    retention: 'workstream',
    title: 'Workstream input',
    sourceRefs: ['task:curate-task'],
    relevance: { paths: [], workstreams: ['curate-task'], sessions: [] },
  });
  const options = { task: 'curate-task', outcome: 'workstream-complete' as const };
  const report = curateMemory(runtime, project, { ...options, json: true }, capturedIo());
  const closeProposal = report.closeCandidates.find((p) => p.reference === `memory:${input}`);
  assert.ok(closeProposal);

  const io = capturedIo();
  const applied = memoryCuration(
    runtime,
    project,
    { ...options, apply: [closeProposal.proposalId], yes: true },
    io,
  ) as import('../memory-curation-contract.js').MemoryCurationApplyReport;
  assert.equal(applied.status, 'passed');
  assert.equal(applied.items[0]?.validation.status, 'passed');
  assert.equal(
    withStorageRead(runtime, project, (db) => readDocumentRow(db, input)?.status),
    'complete',
  );
  assert.equal(JSON.parse(elementAt(io.logs, 0)).mode, 'applied');
});
