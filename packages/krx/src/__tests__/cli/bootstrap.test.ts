import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { bootstrapProject } from '../../commands/bootstrap/bootstrap.js';
import { initProject } from '../../commands/init.js';
import { initTask } from '../../commands/task/task.js';
import { readBootstrapMemory } from '../../lib/bootstrap/bootstrap-memory.js';
import { centralProjectTaskRoot } from '../../lib/memory/project/central-store.js';
import { readProjectBinding } from '../../lib/memory/project/project-registry-files.js';
import { projectNamespace } from '../../lib/memory/storage/memory-identity.js';
import { withStorageTransaction } from '../../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../lib/memory/storage/write/write-validated.js';
import { projectSnapshot } from '../../lib/workspace/project-snapshot.js';
import { capturedIo, harnessRuntime, sourceHarnessRoot } from '../helpers/harness.js';
import { testDocument } from '../helpers/memory-storage.js';

function fixture({ git = true }: { git?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'harness-bootstrap-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  if (git) execFileSync('git', ['-C', project, 'init', '-q']);
  return { root, project, runtime: harnessRuntime(root) };
}

function tree(root: string): string[] {
  return readdirSync(root, { recursive: true, encoding: 'utf8' }).map(String).sort();
}

test('bootstrap distinguishes an uninitialized non-Git project without writing', () => {
  const { project, runtime } = fixture({ git: false });
  const before = tree(project);
  const report = bootstrapProject(runtime, project, { json: true }, capturedIo());
  assert.equal(report.version, 3);
  assert.equal(report.detail, 'brief');
  assert.equal(report.projectSummary.dirty, null);
  assert.equal(report.memory.state, 'uninitialized');
  assert.equal('metadata' in report.memory, false);
  assert.deepEqual(report.taskSummaries, []);
  assert.equal(report.truncated, false);
  assert.deepEqual(tree(project), before);
});

test('bootstrap aggregates dirty Git state; schema 2 Memory is valid and Tasks stay in their independent store', () => {
  const { project, runtime } = fixture();
  initProject(runtime, project, capturedIo());
  initTask(
    runtime,
    { project, id: 'bootstrap-one', objective: 'First active task', acceptance: ['First passes'] },
    capturedIo(),
  );
  initTask(
    runtime,
    {
      project,
      id: 'bootstrap-two',
      objective: 'Second active task',
      acceptance: ['Second passes'],
    },
    capturedIo(),
  );
  writeFileSync(join(project, 'dirty.txt'), 'dirty');
  const before = tree(project);

  const report = bootstrapProject(runtime, project, { detail: 'full', json: true }, capturedIo());
  assert.equal(report.projectSummary.dirty, true);
  // The managed schema 2 layout is read through bounded SQL, never frontmatter.
  assert.equal(report.memory.state, 'valid');
  assert.equal(report.memory.maintenance, null);
  assert.deepEqual(report.memory.metadata, []);
  // Task v4 ledgers live in the independent central Task store; bootstrap reads
  // them there and surfaces both active Tasks instead of an empty result.
  assert.equal(report.taskState, 'ok');
  assert.deepEqual(report.taskSummaries.map((summary) => summary.id).sort(), [
    'bootstrap-one',
    'bootstrap-two',
  ]);
  assert.ok(report.taskSummaries.every((summary) => summary.status === 'in_progress'));
  assert.deepEqual(report.memoryRecommendations, []);
  assert.deepEqual(tree(project), before);
});

test('bootstrap distinguishes partial roots and rejects legacy layouts fail-closed', () => {
  const partial = fixture();
  mkdirSync(join(partial.project, '.agent-docs'));
  writeFileSync(join(partial.project, '.agent-docs', 'README.md'), '# partial');
  assert.equal(
    bootstrapProject(partial.runtime, partial.project, { detail: 'full' }, capturedIo()).memory
      .state,
    'partial',
  );

  const legacy = fixture();
  mkdirSync(join(legacy.project, '.agent-docs'), { recursive: true });
  writeFileSync(join(legacy.project, '.agent-docs', 'README.md'), '# legacy\n');
  writeFileSync(join(legacy.project, '.agent-docs', 'core.md'), '# legacy core\n');
  const report = bootstrapProject(legacy.runtime, legacy.project, { detail: 'full' }, capturedIo());
  assert.equal(report.memory.state, 'invalid');
  assert.equal(report.memory.core, null);
  assert.deepEqual(report.memory.metadata, []);
  assert.ok(report.reasons.some((reason) => /unsupported-schema/.test(reason)));
});

test('bootstrap defaults to a compact brief and preserves full audit detail on request', () => {
  const { project, runtime } = fixture();
  initProject(runtime, project, capturedIo());
  for (let index = 0; index < 6; index += 1) {
    initTask(
      runtime,
      {
        project,
        id: `brief-task-${index}`,
        objective: `Resume task ${index}`,
        acceptance: [`Task ${index} passes`],
      },
      capturedIo(),
    );
  }
  const binding = readProjectBinding(runtime.stateRoot, project);
  if (!binding) throw new Error('Expected a project binding');
  const namespace = projectNamespace(binding.projectId);
  withStorageTransaction(runtime, project, ({ root, db, now }) => {
    for (let index = 0; index < 3; index += 1) {
      writeValidatedDocument(
        root,
        db,
        testDocument(namespace, { title: `Active finding ${index}` }),
        { now },
      );
    }
  });

  const brief = bootstrapProject(runtime, project, { json: true }, capturedIo());
  const full = bootstrapProject(runtime, project, { detail: 'full', json: true }, capturedIo());

  assert.equal(brief.version, 3);
  assert.equal(brief.detail, 'brief');
  assert.equal('metadata' in brief.memory, false);
  assert.equal('core' in brief.memory, false);
  assert.equal('maintenance' in brief.memory, false);
  // The compatibility alias is gone; recommendations only use the new field.
  assert.equal('recommended' in brief.memory, false);
  // Task v4 ledgers are read from the independent central Task store: brief
  // keeps its 4-ledger budget and discloses the two omitted active Tasks.
  assert.equal(brief.taskSummaries.length, 4);
  assert.equal(brief.omitted.activeTasks, 2);
  assert.equal(brief.omitted.recommendations, 0);
  assert.ok(brief.omitted.sections.includes('memory.maintenance'));
  assert.ok(brief.omitted.sections.includes('task.evidence'));

  assert.equal(full.detail, 'full');
  assert.ok(Array.isArray(full.memory.metadata));
  assert.equal(full.memory.state, 'valid');
  assert.equal(full.memory.metadata.length, 3);
  assert.ok(full.memory.core);
  assert.equal(full.memory.maintenance, null);
  assert.equal(full.taskSummaries.length, 6);
  assert.deepEqual(full.omitted, { sections: [], activeTasks: 0, recommendations: 0 });
  assert.ok(JSON.stringify(brief).length < JSON.stringify(full).length);
});

test('bootstrap rejects a legacy root without reading any frontmatter body', () => {
  const { project, runtime } = fixture();
  const memoryRoot = join(project, '.agent-docs');
  mkdirSync(memoryRoot, { recursive: true });
  writeFileSync(join(memoryRoot, 'README.md'), '# legacy\n');
  writeFileSync(join(memoryRoot, 'core.md'), '# legacy core\n');
  writeFileSync(
    join(memoryRoot, 'malformed.md'),
    '---\ntitle: [unterminated\n---\n\nLEGACY_BODY_MUST_NOT_LOAD\n',
  );
  const snapshot = projectSnapshot(project, { runtime });
  const reasons: string[] = [];

  const report = readBootstrapMemory(runtime, snapshot, reasons);

  assert.equal(report.state, 'invalid');
  assert.equal(report.core, null);
  assert.deepEqual(report.metadata, []);
  assert.equal(report.maintenance, null);
  assert.ok(reasons.some((reason) => /unsupported-schema/.test(reason)));
  assert.equal(JSON.stringify(report).includes('LEGACY_BODY_MUST_NOT_LOAD'), false);
});

test('bootstrap omitted.activeTasks counts only active ledgers, never closed or foreign ones', () => {
  const { project, runtime } = fixture();
  initProject(runtime, project, capturedIo());
  initTask(
    runtime,
    { project, id: 'active-one', objective: 'Active', acceptance: ['Done'] },
    capturedIo(),
  );
  // Four closed ledgers touched after the active one must not inflate omission
  // nor push the active summary out of the brief budget.
  const binding = readProjectBinding(runtime.stateRoot, project);
  if (!binding) throw new Error('Expected a project binding');
  const taskRoot = centralProjectTaskRoot(runtime, binding.projectId);
  for (let index = 0; index < 4; index += 1) {
    initTask(
      runtime,
      { project, id: `closed-${index}`, objective: 'Closed', acceptance: ['Done'] },
      capturedIo(),
    );
    const path = join(taskRoot, 'working', `closed-${index}`, 'task.json');
    const ledger = JSON.parse(readFileSync(path, 'utf8'));
    ledger.status = 'superseded';
    writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`);
  }
  const brief = bootstrapProject(runtime, project, { json: true }, capturedIo());
  assert.deepEqual(
    brief.taskSummaries.map((summary) => summary.id),
    ['active-one'],
  );
  assert.equal(brief.omitted.activeTasks, 0);
  assert.equal(brief.scan.activeTasks, 1);
  assert.equal(brief.scan.closedTasks, 4);
  assert.equal(brief.scan.discoveredTasks, 5);
  assert.equal(brief.truncated, false);
});

test('bootstrap folds documentation routing of the verbatim request into the startup command', () => {
  const { project, runtime: base } = fixture();
  const runtime = harnessRuntime(dirname(base.harnessHome), {
    docsRoot: join(sourceHarnessRoot, 'docs'),
  });
  initProject(runtime, project, capturedIo());

  const plain = bootstrapProject(runtime, project, { json: true }, capturedIo());
  assert.equal(plain.route, null);
  assert.equal(plain.skill, join(runtime.harnessRoot, 'SKILL.md'));

  const io = capturedIo();
  const routed = bootstrapProject(runtime, project, { query: ['修复登录偶发失败的 bug'] }, io);
  assert.ok(routed.route);
  assert.equal(routed.route.status, 'matched');
  assert.equal(routed.route.intent.requested, 'change');
  assert.equal(routed.route.ask, null);
  assert.deepEqual(routed.route.load.slice(0, 2), [
    join(runtime.docsRoot, 'core', 'execution-loop.md'),
    join(runtime.docsRoot, 'playbooks', 'change.md'),
  ]);
  assert.equal(new Set(routed.route.load).size, routed.route.load.length);
  assert.ok(io.logs.some((line) => line === 'Route: matched change'));
  assert.ok(io.logs.some((line) => line.startsWith('Load: ')));

  const explicit = bootstrapProject(
    runtime,
    project,
    { query: ['评审 permissions 设计，用批判性思维'], intent: 'review' },
    capturedIo(),
  );
  assert.equal(explicit.route?.intent.source, 'explicit');
  assert.ok(explicit.route?.reasoningModes.length);
  assert.equal(
    explicit.route?.load.at(-1),
    join(runtime.docsRoot, 'references', 'reasoning-modes.md'),
  );

  const unmatched = bootstrapProject(runtime, project, { query: ['帮我看看这个'] }, capturedIo());
  assert.equal(unmatched.route?.status, 'unmatched');
  assert.deepEqual(unmatched.route?.load, []);
  assert.match(unmatched.route?.ask ?? '', /ask the user which action/);

  const ambiguous = bootstrapProject(
    runtime,
    project,
    { query: ['先评审这个模块，然后帮我修复并发布'] },
    capturedIo(),
  );
  if (ambiguous.route?.status === 'ambiguous') {
    assert.match(ambiguous.route.ask ?? '', /matches several playbooks/);
    assert.deepEqual(ambiguous.route.load, []);
  }

  // Same PEM envelope fixture as secret-hygiene.test.ts: no real credential shape.
  const privateKeyEnvelope = ['-----BEGIN', 'DSA PRIVATE KEY-----'].join(' ');
  assert.throws(
    () => bootstrapProject(runtime, project, { query: [privateKeyEnvelope] }, capturedIo()),
    /secret/i,
  );
});
