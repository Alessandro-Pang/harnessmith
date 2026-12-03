import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { closeTask, initTask } from '../../commands/task/task.js';
import { verifyAcceptance } from '../../commands/task/task-verification.js';
import { readHandoffTransferBrief } from '../../lib/backup/bundle/handoff-transfer.js';
import { remoteManifest } from '../../lib/backup/git/run/git-backup-run-remote.js';
import { readBootstrapTasks } from '../../lib/bootstrap/bootstrap-tasks.js';
import {
  appendCaptureEvents,
  captureEventLimits,
  captureEventsPath,
  newCaptureEventId,
  newCaptureRunId,
  readCaptureEventWindow,
} from '../../lib/memory/capture/capture-events.js';
import { validateHandoffGenerations } from '../../lib/memory/core/rules/memory-handoff-generation-rules.js';
import { curationWorkspaceDigest } from '../../lib/memory/curation/memory-curation-contract.js';
import { loadCurationDocuments } from '../../lib/memory/curation/memory-curation-documents.js';
import { resolveClaimableHandoff } from '../../lib/memory/handoff/handoff-offer.js';
import { captureHandoffStorage } from '../../lib/memory/handoff/handoff-store.js';
import { supersedeDocument } from '../../lib/memory/lifecycle/document-lifecycle.js';
import { memoryMaintenanceReport } from '../../lib/memory/maintenance/memory-maintenance.js';
import { storageCheck } from '../../lib/memory/storage/check/storage-check.js';
import { queryDocumentRows } from '../../lib/memory/storage/storage-query.js';
import { addDocumentLinks } from '../../lib/memory/storage/storage-rows.js';
import { withStorageTransaction } from '../../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../lib/memory/storage/write/write-validated.js';
import { taskPath } from '../../lib/task/task-store.js';
import { workflowRelationsForScope } from '../../lib/workflow/workflow-relations.js';
import { readProjectRemoteUrls } from '../../lib/workspace/project-remotes.js';
import type { ProjectSnapshot } from '../../types.js';
import { capturedIo } from '../helpers/harness.js';
import { storageFixture, testDocument } from '../helpers/memory-storage.js';
import { bindVerifier, exitZeroVerifier, taskProjectFixture } from '../helpers/task-project.js';
import { resolveTaskRoot } from '../helpers/task-store.js';

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'krx-lib-misc-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('handoff generation validation reports portable base identity collisions', () => {
  const io = capturedIo();
  const state = new Map([
    [
      'shared-base',
      [
        { generation: 1, path: 'a.md', sessionBase: 'shared-base', status: 'complete' },
        { generation: 2, path: 'b.md', sessionBase: 'Shared-Base', status: 'active' },
      ],
    ],
  ]);
  assert.ok(validateHandoffGenerations(state, io) > 0);
  assert.match(io.errors.join('\n'), /Portable handoff base identity collision: a.md, b.md/);
});

test('storage queries filter by status and reject invalid limits', () => {
  const fixture = storageFixture();
  const active = testDocument(fixture.namespace, { title: 'Active' });
  const closed = testDocument(fixture.namespace, { title: 'Closed', status: 'complete' });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, active, { now });
    writeValidatedDocument(root, db, closed, { now });
  });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    const rows = queryDocumentRows(db, {
      namespaces: [fixture.namespace],
      statuses: ['complete'],
    });
    assert.deepEqual(
      rows.map((row) => row.memory_id),
      [closed.metadata.memoryId],
    );
    assert.deepEqual(queryDocumentRows(db, { namespaces: [] }), []);
    assert.throws(
      () => queryDocumentRows(db, { namespaces: [fixture.namespace], limit: 0 }),
      /Invalid storage query limit/,
    );
  });
});

test('curation workspace digest excludes git and agent-docs metadata', () => {
  const root = tempRoot();
  const project = join(root, 'project');
  mkdirSync(join(project, '.git'), { recursive: true });
  mkdirSync(join(project, '.agent-docs'), { recursive: true });
  writeFileSync(join(project, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(project, '.agent-docs', 'core.md'), '# core\n');
  writeFileSync(join(project, 'source.ts'), 'export const value = 1;\n');
  const first = curationWorkspaceDigest(project);
  assert.match(first, /^sha256:[a-f0-9]{64}$/);
  writeFileSync(join(project, '.git', 'HEAD'), 'ref: refs/heads/other\n');
  writeFileSync(join(project, '.agent-docs', 'core.md'), '# changed\n');
  assert.equal(curationWorkspaceDigest(project), first);
  writeFileSync(join(project, 'source.ts'), 'export const value = 2;\n');
  assert.notEqual(curationWorkspaceDigest(project), first);
});

test('remote discovery orders origin first and keeps multiple remotes deterministic', () => {
  const root = tempRoot();
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  execFileSync('git', ['-C', project, 'init', '-q']);
  execFileSync('git', [
    '-C',
    project,
    'remote',
    'add',
    'upstream',
    'https://example.com/Team/Upstream.git',
  ]);
  execFileSync('git', [
    '-C',
    project,
    'remote',
    'add',
    'origin',
    'https://example.com/Team/Origin.git',
  ]);
  execFileSync('git', [
    '-C',
    project,
    'remote',
    'add',
    'backup',
    'https://example.com/Team/Backup.git',
  ]);
  const urls = readProjectRemoteUrls(project);
  assert.equal(urls[0], 'https://example.com/Team/Origin.git');
  assert.deepEqual([...urls].sort(), [
    'https://example.com/Team/Backup.git',
    'https://example.com/Team/Origin.git',
    'https://example.com/Team/Upstream.git',
  ]);
});

test('handoff transfer briefs reject unknown keys and invalid identities', () => {
  const valid = {
    format: 'kyrbis-handoff-transfer',
    schemaVersion: 1,
    sourceTaskId: 'source-task',
    sourcePath:
      'content/project-prj_11111111-1111-4111-8111-111111111111/mem_0123456789abcdef0123456789abcdef.md',
    sessionId: 'workstream-a',
    objective: 'Continue',
    nextAction: 'Next step',
    status: 'active',
    sourceDigest: `sha256:${'a'.repeat(64)}`,
  };
  const resource = (value: unknown) => ({
    path: 'transfer/handoffs/workstream-a.json',
    role: 'transfer-brief' as const,
    encoding: 'utf8' as const,
    bytes: 0,
    sha256: '',
    content: JSON.stringify(value),
  });
  assert.equal(readHandoffTransferBrief(resource(valid)).sessionId, 'workstream-a');
  assert.throws(
    () => readHandoffTransferBrief(resource({ ...valid, extra: true })),
    /Invalid handoff transfer brief/,
  );
  assert.throws(
    () => readHandoffTransferBrief(resource({ ...valid, sourceTaskId: 42 })),
    /Invalid handoff transfer brief/,
  );
  assert.throws(
    () => readHandoffTransferBrief(resource({ ...valid, sourcePath: '/absolute' })),
    /Invalid handoff transfer brief/,
  );
  assert.throws(
    () => readHandoffTransferBrief(resource({ ...valid, sessionId: 'con' })),
    /Invalid handoff transfer brief/,
  );
  assert.throws(
    () => readHandoffTransferBrief(resource({ ...valid, status: 'archived' })),
    /Invalid handoff transfer brief/,
  );
});

test('remote manifest validation rejects non-string aliases', () => {
  const root = tempRoot();
  const manifest = {
    schemaVersion: 2,
    scope: 'project',
    bundleId: 'backup_00000000-0000-0000-0000-000000000000',
    sourceDigest: `sha256:${'a'.repeat(64)}`,
    bundleDigest: `sha256:${'b'.repeat(64)}`,
    project: {
      projectId: 'prj_11111111-1111-4111-8111-111111111111',
      displayName: 'remote',
      remoteAliases: [42],
    },
  };
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest));
  assert.throws(() => remoteManifest(root), /Remote backup manifest is invalid/);
});

test('curation documents carry supersession references and handoff ambiguity fails closed', () => {
  const fixture = storageFixture();
  const write = (overrides = {}) => {
    const input = testDocument(fixture.namespace, overrides);
    withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
      writeValidatedDocument(root, db, input, { now }),
    );
    return input.metadata.memoryId;
  };
  const source = write({ title: 'Source' });
  const replacement = write({ title: 'Replacement' });
  supersedeDocument(fixture.runtime, fixture.projectRoot, source, replacement, capturedIo());
  const third = write({ title: 'Third' });
  supersedeDocument(fixture.runtime, fixture.projectRoot, replacement, third, capturedIo());

  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    const documents = loadCurationDocuments(db);
    const byId = new Map(documents.map((document) => [document.name, document]));
    assert.deepEqual(byId.get(source)?.references, [replacement]);
    assert.ok(byId.get(replacement)?.references.includes(third));
    assert.ok(byId.get(replacement)?.references.includes(source));
  });

  // Two active handoff documents for one workstream generation are ambiguous.
  const handoff = (memoryId: string) => {
    const input = testDocument(fixture.namespace, {
      memoryId,
      type: 'handoff',
      kind: 'episode',
      title: `Handoff ${memoryId}`,
      relevance: { paths: [], workstreams: ['workstream-x'], sessions: ['workstream-x'] },
    });
    withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
      writeValidatedDocument(root, db, input, { now }),
    );
  };
  handoff('mem_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  handoff('mem_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    assert.throws(
      () => resolveClaimableHandoff(db, fixture.namespace, 'workstream-x', 1),
      /Multiple active handoffs for workstream-x generation 1/,
    );
  });
  assert.throws(
    () =>
      captureHandoffStorage(
        fixture.runtime,
        fixture.projectRoot,
        {
          session: 'workstream-x',
          title: 'Recovery',
          objective: 'Continue',
          completed: 'Setup',
          next: 'Next',
          reason: 'manual',
        },
        capturedIo(),
      ),
    /Ambiguous active handoff generations for workstream-x/,
  );
});

test('capture handoff storage advances past closed generations', () => {
  const fixture = storageFixture();
  const options = {
    session: 'workstream-y',
    title: 'Recovery',
    objective: 'Continue',
    completed: 'Setup',
    next: 'Next',
    reason: 'manual' as const,
  };
  const first = captureHandoffStorage(fixture.runtime, fixture.projectRoot, options, capturedIo());
  assert.equal(first.handoffGeneration, 1);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    db.prepare("UPDATE memory_documents SET status = 'complete' WHERE memory_id = ?").run(
      first.memoryId,
    );
  });
  const second = captureHandoffStorage(fixture.runtime, fixture.projectRoot, options, capturedIo());
  assert.equal(second.handoffGeneration, 2);
  assert.equal(second.sessionId, 'workstream-y--g2');
});

test('storage check reports stale and unreachable core entries', () => {
  const fixture = storageFixture();
  const stale = testDocument(fixture.namespace, { title: 'Stale' });
  const unreachable = testDocument(fixture.namespace, { title: 'Unreachable' });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    writeValidatedDocument(root, db, stale, { now });
    writeValidatedDocument(root, db, unreachable, { now });
  });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    db.prepare("UPDATE memory_documents SET status = 'archived' WHERE memory_id = ?").run(
      stale.metadata.memoryId,
    );
    db.prepare('DELETE FROM core_entries WHERE memory_id = ?').run(unreachable.metadata.memoryId);
  });
  const report = storageCheck(fixture.memoryRoot);
  assert.equal(report.valid, false);
  assert.ok(report.issues.some((issue) => issue.includes('stale core entry:')));
  assert.ok(report.issues.some((issue) => issue.includes('active document not core-reachable:')));
});

test('capture event windows trim by byte budget and report the trimmed count', () => {
  const root = tempRoot();
  const stateRoot = join(root, 'state');
  const runId = newCaptureRunId();
  const now = Date.now();
  const events = Array.from({ length: 700 }, (_, index) => ({
    schemaVersion: 2 as const,
    eventId: newCaptureEventId(),
    runId,
    at: new Date(now - index).toISOString(),
    outcome: 'written' as const,
    reasonCode: `reason-${index}-${'x'.repeat(1000)}`,
  }));
  const result = appendCaptureEvents(stateRoot, events, now);
  assert.equal(result.persisted, true);
  const window = readCaptureEventWindow(stateRoot, now);
  assert.equal(window.available, true);
  assert.ok(window.entries.length < events.length);
  assert.equal(window.truncated, true);
  assert.ok(statSync(captureEventsPath(stateRoot)).size <= captureEventLimits.maxBytes);
});

test('task completion lists unbound verifiers and bootstrap reports evidence freshness', () => {
  const { project, runtime } = taskProjectFixture();
  initTask(
    runtime,
    { project, id: 'unbound', objective: 'Unbound verifier', acceptance: ['Done'] },
    capturedIo(),
  );
  const taskRoot = resolveTaskRoot(runtime, project);
  const ledgerPath = taskPath(project, 'unbound', taskRoot);
  const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  ledger.acceptance[0].status = 'passed';
  ledger.acceptance[0].evidence = [
    {
      type: 'test',
      producer: 'harness',
      verificationPassed: true,
      taskId: 'unbound',
      criterionId: 'criterion-1',
      recordedAt: new Date().toISOString(),
      cwd: project,
      workspaceId: ledger.workspaceId,
      head: null,
      workspaceDigest: null,
      scopeDigests: [],
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
      exitCode: 0,
      signal: null,
      timedOut: false,
      outputDigest: `sha256:${'a'.repeat(64)}`,
    },
  ];
  writeFileSync(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`);
  assert.throws(
    () =>
      closeTask(
        { project, id: 'unbound', summary: 'Try to close', status: 'complete' },
        capturedIo(),
        runtime,
      ),
    /verifier is not pre-bound: criterion-1/,
  );

  // A mechanically verified task reports passed evidence freshness in bootstrap.
  initTask(
    runtime,
    {
      project,
      id: 'verified',
      objective: 'Verified task',
      acceptance: [
        JSON.stringify({
          description: 'Mechanical proof',
          verifier: exitZeroVerifier(['verification.txt']),
        }),
      ],
    },
    capturedIo(),
  );
  bindVerifier(runtime, project, 'verified', exitZeroVerifier(['verification.txt']));
  verifyAcceptance({ project, id: 'verified', criterion: 'criterion-1' }, capturedIo(), runtime);
  const snapshot: ProjectSnapshot = {
    requested: project,
    root: project,
    name: 'project',
    isGitRepository: true,
    branch: null,
    head: null,
    dirty: null,
    workspaceDigest: null,
    status: [],
    agents: [],
    docs: false,
    memory: { root: taskRoot, exists: true, initialized: true },
    packageManager: null,
    packageScripts: [],
    manifests: [],
  };
  const read = readBootstrapTasks(runtime, snapshot, [], 8);
  const summary = read.summaries.find((entry) => entry.id === 'verified');
  assert.ok(summary);
  assert.equal(summary.acceptanceSummary.passed, 1);
  assert.ok(['fresh', 'stale'].includes(summary.evidenceFreshness));
});

test('maintenance orders multiple supersession cycles and duplicate title groups', () => {
  const fixture = storageFixture();
  const write = (title: string) => {
    const input = testDocument(fixture.namespace, { title });
    withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
      writeValidatedDocument(root, db, input, { now }),
    );
    return input.metadata.memoryId;
  };
  const a = write('Cycle A');
  const b = write('Cycle B');
  const c = write('Cycle C');
  const d = write('Cycle D');
  write('Zebra title');
  write('zebra title');
  write('Apple title');
  write('apple title');
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    addDocumentLinks(db, a, [{ relation: 'superseded-by', targetMemoryId: b }]);
    addDocumentLinks(db, b, [{ relation: 'superseded-by', targetMemoryId: a }]);
    addDocumentLinks(db, c, [{ relation: 'superseded-by', targetMemoryId: d }]);
    addDocumentLinks(db, d, [{ relation: 'superseded-by', targetMemoryId: c }]);
  });
  const report = memoryMaintenanceReport(fixture.runtime, fixture.projectRoot, {
    today: '2026-11-29',
    readRelations: workflowRelationsForScope,
  });
  assert.equal(report.supersessionCycles.length, 2);
  assert.deepEqual(
    report.supersessionCycles.map((cycle) => cycle.join(',')),
    [...report.supersessionCycles.map((cycle) => cycle.join(','))].sort(),
  );
  assert.deepEqual(
    report.duplicateTitles.map((entry) => entry.title),
    ['apple title', 'zebra title'],
  );
});
