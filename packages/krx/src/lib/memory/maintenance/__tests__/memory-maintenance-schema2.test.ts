import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo } from '../../../../__tests__/helpers/harness.js';
import {
  type StorageFixture,
  storageFixture,
  testDocument,
} from '../../../../__tests__/helpers/memory-storage.js';
import { memoryMaintenance } from '../../../../commands/memory/memory-maintenance.js';
import { initTask } from '../../../../commands/task/task.js';
import {
  assertAcceptanceEvidenceRole,
  workflowRelationsForScope,
} from '../../../workflow/workflow-relations.js';
import {
  archiveDocument,
  closeDocument,
  supersedeDocument,
} from '../../lifecycle/document-lifecycle.js';
import { addDocumentLinks, readDocumentRow } from '../../storage/storage-rows.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { writeValidatedDocument } from '../../storage/write/write-validated.js';
import { memoryMaintenanceReport } from '../memory-maintenance.js';

const today = '2026-11-29';

function writeDoc(fixture: StorageFixture, overrides = {}, body?: string): string {
  const input = testDocument(fixture.namespace, overrides, body);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  return input.metadata.memoryId;
}

function report(fixture: StorageFixture) {
  return memoryMaintenanceReport(fixture.runtime, fixture.projectRoot, {
    today,
    readRelations: workflowRelationsForScope,
  });
}

test('maintenance on an empty managed store reports none without mutations', () => {
  const fixture = storageFixture();
  const result = report(fixture);
  assert.equal(result.version, 2);
  assert.equal(result.mode, 'report-only');
  assert.deepEqual(result.mutation, { status: 'unchanged', reasonCode: 'report-only' });
  assert.deepEqual(result.execution, { status: 'succeeded', reasonCode: 'report-generated' });
  assert.equal(result.totalDocuments, 0);
  assert.deepEqual(result.scan, { status: 'complete', documentsExamined: 0 });
  assert.deepEqual(result.summary, { result: 'none', totalCandidates: 0 });
  assert.deepEqual(result.candidates, []);
  assert.deepEqual(result.unindexed, []);
  assert.deepEqual(result.expiredWorking, []);
  assert.deepEqual(result.closed, []);
  assert.deepEqual(result.duplicateTitles, []);
  assert.deepEqual(result.supersessionCycles, []);
  assert.deepEqual(result.staleCoreEntries, []);
  assert.equal(result.activeInputCount, 0);
  assert.equal(result.relations.summary.conflicts, 0);
});

test('maintenance surfaces lifecycle, reachability, supersession and source candidates', () => {
  const fixture = storageFixture();
  const expired = writeDoc(fixture, {
    kind: 'working',
    expiresAt: '2026-11-01',
    title: 'Expired working note',
  });
  const notExpired = writeDoc(fixture, {
    kind: 'working',
    expiresAt: '2026-12-31',
    title: 'Future working note',
  });
  const closedInput = writeDoc(fixture, { kind: 'input', title: 'Closed input' });
  closeDocument(fixture.runtime, fixture.projectRoot, closedInput, capturedIo());
  writeDoc(fixture, { kind: 'input', title: 'Active input' });
  const duplicateA = writeDoc(fixture, { title: 'Same Title' });
  const duplicateB = writeDoc(fixture, { title: 'same title' });
  const archivedTitle = writeDoc(fixture, { title: 'same title', status: 'archived' });
  const cycleA = writeDoc(fixture, { title: 'Cycle A' });
  const cycleB = writeDoc(fixture, { title: 'Cycle B' });
  const supersededSource = writeDoc(fixture, { title: 'Superseded source' });
  const replacement = writeDoc(fixture, { title: 'Replacement' });
  supersedeDocument(
    fixture.runtime,
    fixture.projectRoot,
    supersededSource,
    replacement,
    capturedIo(),
  );
  const noAnchors = writeDoc(fixture, {
    kind: 'distilled',
    type: 'finding',
    sourceRefs: [],
    title: 'No anchors',
  });
  const unindexed = writeDoc(fixture, { title: 'Unindexed active' });
  const stale = writeDoc(fixture, { title: 'Stale core entry' });

  // Simulate drift the lifecycle owners normally prevent: a supersession cycle,
  // a missing Core projection entry and a Core entry pointing at a closed row.
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    addDocumentLinks(db, cycleA, [{ relation: 'superseded-by', targetMemoryId: cycleB }]);
    addDocumentLinks(db, cycleB, [{ relation: 'superseded-by', targetMemoryId: cycleA }]);
    db.prepare('DELETE FROM core_entries WHERE memory_id = ?').run(unindexed);
    db.prepare("UPDATE memory_documents SET status = 'archived' WHERE memory_id = ?").run(stale);
  });

  const rowsBefore = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    [expired, closedInput, cycleA, unindexed, stale].map((id) => readDocumentRow(db, id)),
  );
  const result = report(fixture);
  assert.equal(result.summary.result, 'candidates');
  assert.deepEqual(result.expiredWorking, [expired]);
  assert.ok(result.closed.includes(closedInput));
  assert.ok(result.closed.includes(supersededSource));
  assert.equal(result.activeInputCount, 1);
  assert.deepEqual(result.unindexed, [unindexed]);
  assert.equal(result.staleCoreEntries.length, 1);
  assert.deepEqual(result.supersessionCycles, [[cycleA, cycleB].sort()]);
  assert.deepEqual(
    result.duplicateTitles.filter((entry) => entry.title === 'same title'),
    [{ title: 'same title', memoryIds: [duplicateA, duplicateB].sort() }],
  );
  assert.ok(!result.duplicateTitles.some((entry) => entry.memoryIds.includes(archivedTitle)));
  assert.ok(!result.expiredWorking.includes(notExpired));

  const byId = new Map(result.candidates.map((candidate) => [candidate.id, candidate]));
  assert.equal(byId.get(`lifecycle:expired-working:${expired}`)?.suggestedAction, 'archive');
  assert.equal(byId.get(`lifecycle:closed-not-archived:${closedInput}`)?.risk, 'low');
  assert.equal(byId.get(`core-reachability:core-unreachable:${unindexed}`)?.risk, 'medium');
  assert.equal(byId.get(`supersession:supersession-cycle:${cycleA}`)?.risk, 'high');
  assert.equal(byId.get(`supersession:supersession-cycle:${cycleB}`)?.risk, 'high');
  assert.ok(
    result.candidates.some(
      (candidate) => candidate.memoryId === noAnchors && candidate.reasonCode === 'no-anchors',
    ),
  );
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.id),
    [...result.candidates.map((candidate) => candidate.id)].sort((a, b) => a.localeCompare(b)),
  );
  assert.equal(result.summary.totalCandidates, result.candidates.length);
  assert.equal(result.sourceVerification.totalDocuments, result.totalDocuments);

  // Report-only: no row changed while producing the report.
  const rowsAfter = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) =>
    [expired, closedInput, cycleA, unindexed, stale].map((id) => readDocumentRow(db, id)),
  );
  assert.deepEqual(rowsAfter, rowsBefore);
});

test('maintenance command renders text and JSON and rejects secret-bearing scopes', () => {
  const fixture = storageFixture();
  writeDoc(fixture, { kind: 'working', expiresAt: '2026-11-01', title: 'Expired note' });
  const text = capturedIo();
  const textReport = memoryMaintenance(fixture.runtime, fixture.projectRoot, {}, text);
  assert.equal(textReport.summary.result, 'candidates');
  assert.ok(text.logs.some((line) => line.startsWith('Memory maintenance: ')));
  assert.ok(text.logs.some((line) => line.includes('Result: candidates')));
  assert.ok(text.logs.some((line) => line.includes('lifecycle/proposed expired-working')));
  assert.ok(text.logs.some((line) => line.includes('Expired working memory: 1')));

  const json = capturedIo();
  const jsonReport = memoryMaintenance(fixture.runtime, fixture.projectRoot, { json: true }, json);
  assert.deepEqual(JSON.parse(json.logs.join('\n')), jsonReport);
  assert.deepEqual(json.errors, []);

  assert.throws(
    () => memoryMaintenance(fixture.runtime, 'AKIAIOSFODNN7EXAMPLE', {}, capturedIo()),
    /secret/i,
  );
});

test('workflow relations report orphan task references and cross-workstream bindings', () => {
  const fixture = storageFixture();
  execFileSync('git', ['-C', fixture.projectRoot, 'init', '-q']);
  initTask(
    fixture.runtime,
    { project: fixture.projectRoot, id: 'alpha', objective: 'Alpha', acceptance: ['Done'] },
    capturedIo(),
  );
  const orphan = writeDoc(fixture, {
    kind: 'working',
    sourceRefs: ['task:ghost'],
    title: 'Orphan reference',
  });
  const cross = writeDoc(fixture, {
    kind: 'working',
    sourceRefs: ['task:alpha'],
    relevance: { paths: [], workstreams: ['beta'], sessions: [] },
    title: 'Cross workstream',
  });
  const bound = writeDoc(fixture, {
    kind: 'working',
    sourceRefs: ['task:alpha'],
    relevance: { paths: [], workstreams: ['alpha'], sessions: ['ses_1'] },
    title: 'Bound progress',
  });
  const handoff = writeDoc(fixture, { type: 'handoff', kind: 'episode', title: 'Handoff' });
  const distilled = writeDoc(fixture, { kind: 'distilled', title: 'Distilled' });
  const input = writeDoc(fixture, {
    kind: 'input',
    relevance: { paths: [], workstreams: ['alpha'], sessions: [] },
    title: 'Input',
  });

  const relations = workflowRelationsForScope(fixture.runtime, fixture.projectRoot);
  assert.equal(relations.summary.tasks, 1);
  assert.equal(relations.tasks[0]?.task, 'alpha');
  const byReference = new Map(relations.memory.map((entry) => [entry.reference, entry]));
  assert.equal(byReference.get(`memory:${orphan}`)?.lifecycleRole, 'task-progress');
  assert.equal(byReference.get(`memory:${handoff}`)?.lifecycleRole, 'recovery-state');
  assert.equal(byReference.get(`memory:${distilled}`)?.lifecycleRole, 'durable-knowledge');
  assert.equal(byReference.get(`memory:${input}`)?.lifecycleRole, 'workstream-state');
  assert.equal(byReference.get(`memory:${bound}`)?.session, 'ses_1');
  assert.deepEqual(byReference.get(`memory:${cross}`)?.taskRefs, ['alpha']);
  const conflicts = relations.conflicts;
  assert.ok(
    conflicts.some(
      (conflict) =>
        conflict.code === 'orphan-task-reference' && conflict.reference === `memory:${orphan}`,
    ),
  );
  assert.ok(
    conflicts.some(
      (conflict) =>
        conflict.code === 'cross-workstream-binding' && conflict.reference === `memory:${cross}`,
    ),
  );
  assert.ok(!conflicts.some((conflict) => conflict.reference === `memory:${bound}`));
  assert.equal(relations.summary.conflicts, conflicts.length);

  const maintenance = report(fixture);
  assert.equal(maintenance.relations.summary.conflicts, conflicts.length);
});

test('acceptance evidence rejects managed recovery state but allows authoritative files', () => {
  const fixture = storageFixture();
  const finding = writeDoc(fixture, { type: 'finding', kind: 'distilled', title: 'Finding' });
  const handoff = writeDoc(fixture, { type: 'handoff', kind: 'episode', title: 'Handoff' });
  const findingPath = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    const row = readDocumentRow(db, finding);
    assert.ok(row);
    return join(fixture.memoryRoot, row.body_path);
  });
  const handoffPath = withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    const row = readDocumentRow(db, handoff);
    assert.ok(row);
    return join(fixture.memoryRoot, row.body_path);
  });

  // Outside the memory root: untouched.
  assert.doesNotThrow(() =>
    assertAcceptanceEvidenceRole(
      fixture.runtime,
      fixture.projectRoot,
      join(fixture.projectRoot, 'evidence.txt'),
      fixture.memoryRoot,
    ),
  );
  // Inside the root but not a managed body: nothing here is Memory recovery
  // state. The file lives under content/ so the managed root layout stays intact.
  const plain = join(fixture.memoryRoot, 'content', `project-${fixture.projectId}`, 'plain.txt');
  writeFileSync(plain, 'not a managed body\n', { mode: 0o600 });
  assert.doesNotThrow(() =>
    assertAcceptanceEvidenceRole(fixture.runtime, fixture.projectRoot, plain, fixture.memoryRoot),
  );
  // Authoritative finding bodies may back evidence.
  assert.doesNotThrow(() =>
    assertAcceptanceEvidenceRole(
      fixture.runtime,
      fixture.projectRoot,
      findingPath,
      fixture.memoryRoot,
    ),
  );
  // Managed handoff recovery state must never satisfy acceptance.
  assert.throws(
    () =>
      assertAcceptanceEvidenceRole(
        fixture.runtime,
        fixture.projectRoot,
        handoffPath,
        fixture.memoryRoot,
      ),
    /Handoff recovery state cannot be used as acceptance evidence/,
  );
  // A managed body whose row vanished fails closed as well.
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    db.prepare('DELETE FROM memory_documents WHERE memory_id = ?').run(finding);
  });
  assert.throws(
    () =>
      assertAcceptanceEvidenceRole(
        fixture.runtime,
        fixture.projectRoot,
        findingPath,
        fixture.memoryRoot,
      ),
    /Handoff recovery state cannot be used as acceptance evidence/,
  );
});

test('archive transitions feed the closed candidate list without erasing bodies', () => {
  const fixture = storageFixture();
  const complete = writeDoc(fixture, { title: 'Complete note' });
  closeDocument(fixture.runtime, fixture.projectRoot, complete, capturedIo());
  archiveDocument(fixture.runtime, fixture.projectRoot, complete, {}, capturedIo());
  const result = report(fixture);
  assert.ok(!result.closed.includes(complete));
  assert.ok(!result.candidates.some((candidate) => candidate.memoryId === complete));
});
