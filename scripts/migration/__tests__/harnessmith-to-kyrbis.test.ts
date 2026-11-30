import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'vitest';

const script = fileURLToPath(new URL('../harnessmith-to-kyrbis.mjs', import.meta.url));
const temporaryRoots: string[] = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-migration-'));
  temporaryRoots.push(root);
  const home = join(root, 'home');
  const project = join(root, 'project');
  mkdirSync(home, { recursive: true });
  mkdirSync(project, { recursive: true });
  return { root, home, project };
}

function write(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function json(path: string, value: unknown) {
  write(path, `${JSON.stringify(value, null, 2)}\n`);
}

function memoryDocument(type: string, extra = '') {
  return `---\ntitle: Fixture ${type}\ndescription: Fixture ${type}\ntype: ${type}\nmemory-kind: distilled\nstatus: active\nschema-version: 1\n${extra}---\n\nFixture body.\n`;
}

function snapshot(root: string) {
  const result: Record<string, string> = {};
  const walk = (path: string) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      const relative = child.slice(root.length + 1);
      if (entry.isDirectory()) walk(child);
      else if (entry.isSymbolicLink()) result[relative] = `link:${requireReadlink(child)}`;
      else result[relative] = createHash('sha256').update(readFileSync(child)).digest('hex');
    }
  };
  walk(root);
  return result;
}

function requireReadlink(path: string) {
  return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : '';
}

function linkDigest(target: string) {
  return createHash('sha256').update(`symlink::${target}\n`).digest('hex');
}

async function load() {
  return import(script);
}

type PlanItem = { action: string; source: string; kind?: string; target?: string };

function planItems(report: { plan: PlanItem[] }) {
  return report.plan;
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('the migration entrypoint exists', () => {
  assert.equal(existsSync(script), true);
});

test('inventories hub installations and creates per-document migration plans', async () => {
  const { home, project } = fixture();
  const hub = join(home, '.agents', 'harnessmith');
  const entry = join(hub, 'entry', 'AGENTS.md');
  const skill = join(hub, 'skills', 'agent-harness');
  const sharedSkill = join(home, '.agents', 'skills', 'agent-harness');
  const codexEntry = join(home, '.codex', 'AGENTS.md');
  write(entry, '# managed entry\n');
  write(join(skill, 'SKILL.md'), '# old skill\n');
  json(join(skill, 'manifest.json'), {
    harnessVersion: '3.0.0',
    schemaVersion: 3,
    memorySchemaVersion: 1,
  });
  mkdirSync(dirname(sharedSkill), { recursive: true });
  symlinkSync(skill, sharedSkill);
  mkdirSync(dirname(codexEntry), { recursive: true });
  symlinkSync(entry, codexEntry);
  json(join(hub, '.harnessmith', 'install.json'), {
    schemaVersion: 2,
    scope: 'hub',
    packageVersion: '0.9.0',
    owners: ['codex'],
    outputs: [
      { path: skill, checksum: 'skill-digest', backup: null },
      { path: entry, checksum: 'entry-digest', backup: null },
      { path: sharedSkill, checksum: linkDigest(skill), backup: null, link: skill },
    ],
  });
  json(join(home, '.codex', '.harnessmith', 'install.json'), {
    schemaVersion: 2,
    scope: 'adapter',
    adapter: 'codex',
    packageVersion: '0.9.0',
    hub,
    outputs: [
      {
        path: codexEntry,
        checksum: linkDigest(entry),
        backup: null,
        link: join(hub, 'wrong-entry'),
      },
    ],
  });
  write(join(hub, 'rules', 'AGENTS.md'), '# personal rules\n');
  write(join(hub, 'rules', 'projects', 'repository-map.yaml'), 'schemaVersion: 1\n');
  write(join(hub, 'rules', 'projects', 'repository-map.md'), '# generated\n');
  write(join(hub, 'rules', 'projects', 'repository-map.legacy.md'), '# legacy\n');
  write(join(hub, 'memory', 'profile.md'), memoryDocument('user-profile'));
  write(join(hub, 'memory', 'core.md'), memoryDocument('agent-memory-index'));
  write(join(hub, 'memory', 'lesson.md'), memoryDocument('operational-experience'));
  const docs = join(project, '.agent-docs');
  write(
    join(docs, 'inputs', 'input.md'),
    memoryDocument('user-input', 'input-schema-version: 2\n'),
  );
  write(join(docs, 'distilled', 'finding.md'), memoryDocument('analytical-finding'));
  write(join(docs, 'distilled', 'lesson.md'), memoryDocument('operational-experience'));
  write(join(docs, 'sessions', 'handoff.md'), memoryDocument('session-handoff'));
  write(join(docs, 'working', 'note.md'), memoryDocument('working-note'));
  write(join(docs, 'reviews', 'review.md'), memoryDocument('review'));
  write(join(docs, 'profile.md'), memoryDocument('user-profile'));
  write(join(hub, 'memory', 'archive', 'profile.md'), memoryDocument('user-profile'));
  write(join(docs, 'host-evals', 'task.json'), '{}\n');
  write(join(docs, 'evidence', 'result.json'), '{}\n');
  write(join(docs, 'working', 'old', 'acceptance.log'), 'historical evidence\n');
  write(join(docs, 'working', 'old', 'notes', 'nested.md'), '# nested history\n');
  json(join(docs, 'working', 'old', 'task.json'), {
    schemaVersion: 3,
    id: 'old',
    status: 'complete',
    acceptance: [{ id: 'criterion', status: 'passed' }],
  });
  write(join(docs, 'working', 'old', 'progress.md'), '# old progress\n');

  const { createMigrationReport } = await load();
  const report = createMigrationReport({ home, project, env: {} });
  assert.equal(report.source.kind, 'hub-skill-schema2');
  assert.equal(report.readonly, true);
  assert.equal(report.inventory.installations.length, 2);
  assert.equal(report.inventory.installations[1].outputs[0].linkMatches, false);
  assert.ok(
    planItems(report).some(
      (item) => item.source === codexEntry && item.action === 'review-modified-host-file',
    ),
  );
  const actions = planItems(report).map((item) => item.action);
  for (const action of [
    'merge-rules',
    'migrate-repository-map',
    'regenerate',
    'review-profile',
    'convert-memory',
    'review-memory',
    'import-historical-handoff',
    'recreate-task-v4',
    'preserve-evaluation-artifacts',
    'replace-managed-host-file',
    'install-kyrbis-skill',
  ]) {
    assert.ok(actions.includes(action), `missing plan action ${action}`);
  }
  assert.ok(report.prompt.includes('不得直接写 SQLite'));
  assert.ok(report.prompt.includes('不得继承旧 Task 的 complete/passed'));
  assert.equal(report.inventory.targets[0].path, join(home, '.kyrbis'));
  assert.equal(planItems(report).filter((item) => item.kind === 'task').length, 1);
  assert.ok(
    planItems(report).some(
      (item) => item.source === join(docs, 'profile.md') && item.action === 'review-memory',
    ),
  );
  assert.ok(
    planItems(report).some(
      (item) =>
        item.source === join(hub, 'memory', 'archive', 'profile.md') &&
        item.action === 'review-memory',
    ),
  );
  assert.ok(
    planItems(report).some(
      (item) =>
        item.source === join(docs, 'evidence', 'result.json') &&
        item.action === 'review-unclassified',
    ),
  );
  assert.ok(
    planItems(report).some(
      (item) =>
        item.source === join(docs, 'working', 'old', 'acceptance.log') &&
        item.action === 'preserve-task-history',
    ),
  );
  assert.ok(
    planItems(report).some(
      (item) =>
        item.source === join(docs, 'working', 'old', 'notes', 'nested.md') &&
        item.action === 'preserve-task-history',
    ),
  );
});

test('supports main per-host Runtime and legacy global data roots', async () => {
  const { home, project } = fixture();
  const codex = join(home, '.codex');
  const runtime = join(codex, 'agent-harness');
  const entry = join(codex, 'AGENTS.md');
  write(entry, '# managed\n');
  const entryBackup = `${entry}.backup-old`;
  write(entryBackup, '# previous\n');
  const recordBackup = join(codex, '.harnessmith', 'install.json.backup-old');
  write(recordBackup, '{}\n');
  write(
    join(project, '.cursor', '.ignore'),
    '# >>> harnessmith managed files\n# <<< harnessmith managed files\n',
  );
  write(
    join(project, '.git', 'info', 'exclude'),
    '# >>> harnessmith managed files\n# <<< harnessmith managed files\n',
  );
  json(join(codex, '.kyrbis', 'install.json'), { schemaVersion: 4 });
  write(join(runtime, 'dist', 'harness.mjs'), '// runtime\n');
  write(join(runtime, 'state', 'audit', 'event.jsonl'), '{}\n');
  write(join(runtime, 'state', 'search', 'index.json'), '{}\n');
  json(join(runtime, 'manifest.json'), {
    harnessVersion: '2.6.0',
    schemaVersion: 3,
    memorySchemaVersion: 1,
  });
  json(join(codex, '.harnessmith', 'install.json'), {
    schemaVersion: 1,
    adapter: 'codex',
    packageVersion: '0.9.0',
    outputs: [
      { path: runtime, checksum: 'runtime-digest', backup: null },
      { path: entry, checksum: 'entry-digest', backup: entryBackup },
    ],
    recordBackup,
  });
  write(join(home, '.agent-docs', 'profile.md'), memoryDocument('user-profile'));
  write(join(home, '.agent-harness', 'AGENTS.md'), '# rules\n');
  write(join(home, '.claude', 'CLAUDE.md'), '# partial unmanaged residue\n');
  write(join(home, '.agents', 'harnessmith', 'entry', 'AGENTS.md'), '# partial hub residue\n');

  const { createMigrationReport } = await load();
  const report = createMigrationReport({ home, project, env: {} });
  assert.equal(report.source.kind, 'main-install-schema1');
  assert.equal(report.source.manifests[0].harnessVersion, '2.6.0');
  assert.ok(planItems(report).some((item) => item.action === 'archive-runtime'));
  assert.ok(planItems(report).some((item) => item.action === 'rebuild-search-index'));
  assert.ok(planItems(report).some((item) => item.action === 'preserve-audit'));
  assert.ok(planItems(report).some((item) => item.action === 'archive-install-record'));
  assert.equal(
    planItems(report).filter((item) => item.action === 'migrate-ignore-block').length,
    2,
  );
  assert.ok(
    planItems(report).some(
      (item) => item.action === 'preserve-install-backup' && item.source === entryBackup,
    ),
  );
  assert.ok(
    planItems(report).some(
      (item) => item.action === 'preserve-install-backup' && item.source === recordBackup,
    ),
  );
  assert.ok(planItems(report).some((item) => item.action === 'review-existing-kyrbis-record'));
  assert.ok(
    planItems(report).some(
      (item) =>
        item.source === join(home, '.claude', 'CLAUDE.md') && item.action === 'preserve-unmanaged',
    ),
  );
  assert.ok(
    planItems(report).some(
      (item) =>
        item.source === join(home, '.agents', 'harnessmith', 'entry', 'AGENTS.md') &&
        item.action === 'preserve-unmanaged',
    ),
  );
  const memories = report.inventory.memories as { root: string }[];
  const rules = report.inventory.rules as { root: string }[];
  assert.ok(memories.some((item) => item.root === join(home, '.agent-docs')));
  assert.ok(rules.some((item) => item.root === join(home, '.agent-harness')));
});

test('marks modified, unmanaged, sensitive and occupied paths without reading secrets into output', async () => {
  const { home, project } = fixture();
  const codex = join(home, '.codex');
  const entry = join(codex, 'AGENTS.md');
  write(entry, '# user changed\n');
  write(join(codex, 'CLAUDE.md'), '# unmanaged\n');
  json(join(codex, '.harnessmith', 'install.json'), {
    schemaVersion: 1,
    adapter: 'codex',
    packageVersion: '0.9.0',
    outputs: [{ path: entry, checksum: 'not-the-current-digest', backup: null }],
  });
  write(join(home, '.kyrbis', 'existing'), 'occupied\n');
  const accessKey = `AKIA${'A'.repeat(16)}`;
  const privateKeyMarker = '-----BEGIN ' + 'PRIVATE KEY-----';
  write(
    join(project, '.agent-docs', 'inputs', 'secret.md'),
    `---\ntype: ${accessKey}\nschema-version: ${accessKey}\n---\n${privateKeyMarker}\nsecret\n`,
  );
  json(join(project, '.agent-docs', 'working', 'escape', 'task.json'), {
    schemaVersion: 3,
    id: '../../../../outside',
    status: 'complete',
  });

  const { createMigrationReport, renderMarkdown } = await load();
  const report = createMigrationReport({ home, project, env: {} });
  const output = JSON.stringify(report);
  assert.ok(planItems(report).some((item) => item.action === 'review-modified-host-file'));
  assert.ok(planItems(report).some((item) => item.action === 'preserve-unmanaged'));
  assert.ok(planItems(report).some((item) => item.action === 'blocked-sensitive'));
  assert.ok(planItems(report).some((item) => item.action === 'resolve-target-conflict'));
  assert.equal(output.includes('secret\n'), false);
  assert.equal(output.includes('BEGIN PRIVATE KEY'), false);
  assert.equal(output.includes(accessKey), false);
  const escapedTask = planItems(report).find((item) => item.kind === 'task');
  assert.ok(escapedTask?.target?.includes('<new-task-id>'));
  assert.equal(escapedTask?.target?.includes('outside'), false);
  assert.ok(renderMarkdown(report).includes('Agent Prompt'));
});

test('continues after malformed records and marks corrupt Tasks and bindings explicitly', async () => {
  const { home, project } = fixture();
  const recordPath = join(home, '.codex', '.harnessmith', 'install.json');
  json(recordPath, { schemaVersion: 1, adapter: 'codex', outputs: {} });
  const nestedRecord = join(home, '.claude', '.harnessmith', 'install.json');
  const nestedEntry = join(home, '.claude', 'AGENTS.md');
  write(nestedEntry, '# entry\n');
  json(nestedRecord, {
    schemaVersion: 1,
    adapter: 'claude',
    outputs: [{ path: nestedEntry, checksum: 'digest', backup: {} }],
    recordBackup: {},
  });
  write(join(project, '.agent-docs', 'inputs', 'valid.md'), memoryDocument('user-input'));
  write(join(project, '.agent-docs', 'working', 'bad', 'task.json'), '{not json\n');
  write(join(project, '.agent-docs', 'working', 'null', 'task.json'), 'null\n');
  write(
    join(home, '.harnessmith', 'state', 'project-backup', 'bindings', 'bad.json'),
    '{not json\n',
  );
  write(join(home, '.harnessmith', 'state', 'project-backup', 'bindings', 'scalar.json'), 'true\n');
  const { createMigrationReport } = await load();
  const report = createMigrationReport({ home, project, env: {} });
  assert.ok(report.issues.some((item: { path: string }) => item.path === recordPath));
  assert.ok(report.issues.some((item: { path: string }) => item.path === nestedRecord));
  assert.ok(planItems(report).some((item) => item.source === nestedEntry));
  assert.ok(planItems(report).some((item) => item.action === 'convert-memory'));
  assert.ok(
    planItems(report).some(
      (item) => item.source.endsWith('/null/task.json') && item.action === 'review-corrupt-task',
    ),
  );
  assert.ok(
    planItems(report).some(
      (item) => item.source.endsWith('/scalar.json') && item.action === 'review-corrupt-binding',
    ),
  );
});

test('inventories transient-only hosts and rejects non-object install records', async () => {
  const { home, project } = fixture();
  const residue = join(home, '.dsh', '.harnessmith-restore-123');
  write(join(residue, 'state.json'), '{}\n');
  const recordPath = join(home, '.codex', '.harnessmith', 'install.json');
  write(recordPath, 'null\n');
  const orphanBackup = join(home, '.config', 'zed', '.harnessmith', 'install.json.backup-old');
  write(orphanBackup, '{}\n');
  const { createMigrationReport } = await load();
  const report = createMigrationReport({ home, project, env: {} });
  assert.ok(
    planItems(report).some(
      (item) => item.source === residue && item.action === 'review-interrupted-operation',
    ),
  );
  assert.ok(
    planItems(report).some(
      (item) => item.source === orphanBackup && item.action === 'preserve-install-backup',
    ),
  );
  assert.ok(report.issues.some((item: { path: string }) => item.path === recordPath));
});

test('quotes shell metacharacters in the generated POSIX re-inventory command', async () => {
  const { root, home } = fixture();
  const project = join(root, "project-$(touch pwned)-`id`-'quoted'");
  mkdirSync(project);
  const { createMigrationReport } = await load();
  const report = createMigrationReport({ home, project, env: {} });
  const quoted = `'${project.replaceAll("'", "'\\''")}'`;
  assert.ok(report.prompt.includes(`--project ${quoted}`));
  assert.equal(report.prompt.includes(`--project "${project}"`), false);
});

test('CLI emits JSON or Prompt and leaves the complete fixture unchanged', async () => {
  const { root, home, project } = fixture();
  write(join(project, '.agent-docs', 'inputs', 'input.md'), memoryDocument('user-input'));
  const before = snapshot(root);
  const stdout = execFileSync(
    process.execPath,
    [script, '--home', home, '--project', project, '--json'],
    {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    },
  );
  const report = JSON.parse(stdout);
  assert.equal(report.version, 1);
  assert.equal(report.readonly, true);
  const prompt = execFileSync(
    process.execPath,
    [script, '--home', home, '--project', project, '--prompt'],
    {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    },
  );
  assert.ok(prompt.includes('Harnessmith'));
  assert.deepEqual(snapshot(root), before);
  assert.throws(() => execFileSync(process.execPath, [script, '--unknown'], { stdio: 'pipe' }));
});
