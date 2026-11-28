import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { parse, stringify } from 'yaml';
import {
  checkTools,
  listTools,
  recordTool,
  refreshTools,
  selectTool,
} from '../commands/tools/tools.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

function workspace(): {
  root: string;
  runtime: ReturnType<typeof harnessRuntime>;
  project: string;
} {
  const root = mkdtempSync(join(tmpdir(), 'harness-tools-runtime-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  return { root, runtime, project };
}

function inventoryPath(root: string): string {
  return join(root, 'host', 'state', 'tools', 'inventory.yaml');
}

function seedInventory(root: string, content: unknown): void {
  mkdirSync(dirname(inventoryPath(root)), { recursive: true });
  writeFileSync(inventoryPath(root), typeof content === 'string' ? content : stringify(content));
}

function record(values: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'ugrep',
    kind: 'cli',
    capabilities: ['content-search'],
    tier: 'p2',
    invocation: { command: 'ugrep' },
    status: 'verified',
    source: 'path-scan',
    scope: 'machine',
    scopeKey: 'local',
    executionId: 'local',
    os: process.platform,
    checkedAt: '2026-11-28T00:00:00.000Z',
    ...values,
  };
}

function storedRecords(root: string): Array<Record<string, unknown>> {
  return parse(readFileSync(inventoryPath(root), 'utf8')).records;
}

test('select returns a bounded current-inventory projection without probing', () => {
  const { root, runtime, project } = workspace();
  seedInventory(root, {
    schemaVersion: 1,
    records: [
      record({ checkedAt: '2026-11-27T00:00:00.000Z' }),
      record({ id: 'ripgrep', tier: 'p1', invocation: { command: 'rg' } }),
      record({ id: 'silver-searcher', tier: 'p3', invocation: { command: 'ag' } }),
      record({ id: 'grep', tier: 'p3', invocation: { command: 'grep' } }),
    ],
  });

  const report = selectTool(
    runtime,
    { projectRoot: project, capability: 'content-search', limit: 3, json: true },
    capturedIo(),
    {
      resolveCommand() {
        throw new Error('select must not probe commands');
      },
    },
  );

  assert.equal(report.status, 'selected');
  const candidates = report.candidates as Array<{ id: string; status: string }>;
  assert.equal(candidates.length, 3);
  assert.equal(candidates[0]?.id, 'ripgrep');
  assert.ok(candidates.every(({ status }) => status === 'verified'));
});

test('select proposes a read-only refresh rather than assuming availability or writing inventory', () => {
  const { runtime, project } = workspace();
  const report = selectTool(
    runtime,
    { projectRoot: project, capability: 'content-search', limit: 3, json: true },
    capturedIo(),
  );

  assert.equal(report.status, 'discovery-required');
  assert.deepEqual(report.matches, []);
  assert.equal(
    (report.nextAction as { command: string }).command,
    'harness tools refresh content-search --json',
  );
});

test('check discovers commands but never writes inventory', () => {
  const { root, runtime, project } = workspace();
  const report = checkTools(
    runtime,
    { projectRoot: project, capability: 'content-search', limit: 3 },
    capturedIo(),
    {
      resolveCommand(command) {
        return command === 'rg' ? '/opt/rg' : undefined;
      },
    },
  );

  assert.equal(report.action, 'check');
  assert.equal((report.matches as Array<{ id: string; status: string }>).length, 1);
  assert.equal((report.matches as Array<{ id: string }>)[0]?.id, 'ripgrep');
  assert.equal(existsSync(inventoryPath(root)), false);
});

test('refresh defaults to a read-only proposal and apply records an appearance', () => {
  const { root, runtime, project } = workspace();
  const dependencies = {
    resolveCommand(command: string) {
      return command === 'ugrep' ? '/opt/ugrep' : undefined;
    },
    now: () => '2026-11-28T01:02:03.000Z',
  };
  const proposal = refreshTools(
    runtime,
    { projectRoot: project, capability: 'content-search' },
    capturedIo(),
    dependencies,
  );
  assert.equal(proposal.action, 'proposal');
  assert.equal(existsSync(inventoryPath(root)), false);

  const applied = refreshTools(
    runtime,
    { projectRoot: project, capability: 'content-search', apply: true },
    capturedIo(),
    dependencies,
  );
  assert.equal(applied.action, 'applied');
  const ugrep = storedRecords(root).find((entry) => entry.id === 'ugrep');
  assert.equal(ugrep?.status, 'detected');
  assert.equal(ugrep?.checkedAt, '2026-11-28T01:02:03.000Z');
});

test('refresh marks a disappearance missing and preserves other profiles', () => {
  const { root, runtime, project } = workspace();
  seedInventory(root, {
    schemaVersion: 1,
    records: [
      record({ id: 'ripgrep', invocation: { command: 'rg' }, tier: 'p1' }),
      record({ id: 'ripgrep', scopeKey: 'other', executionId: 'other' }),
    ],
  });

  refreshTools(
    runtime,
    { projectRoot: project, capability: 'content-search', apply: true },
    capturedIo(),
    { resolveCommand: () => undefined },
  );

  const current = storedRecords(root).filter((entry) => entry.scopeKey === 'local');
  assert.equal(current.length, 5);
  assert.ok(current.every((entry) => entry.status === 'missing'));
  assert.equal(current.find((entry) => entry.id === 'ripgrep')?.status, 'missing');
  assert.equal(storedRecords(root).find((entry) => entry.scopeKey === 'other')?.status, 'verified');
});

test('project dependency detection does not require a global Playwright executable', () => {
  const { root, runtime, project } = workspace();
  writeFileSync(
    join(project, 'package.json'),
    JSON.stringify({ dependencies: { '@playwright/test': '1.0.0' } }),
  );

  refreshTools(
    runtime,
    { projectRoot: project, capability: 'browser-e2e', apply: true },
    capturedIo(),
    { resolveCommand: () => undefined },
  );

  const playwright = storedRecords(root).find(
    (entry) => entry.id === 'playwright' && entry.scope === 'project',
  );
  assert.equal(playwright?.status, 'detected');
  assert.equal(playwright?.scope, 'project');
  assert.equal(playwright?.source, 'project-manifest');
});

test('host channels remain unknown without evidence and record with matching host evidence', () => {
  const { root, runtime, project } = workspace();
  const unknown = refreshTools(
    runtime,
    { projectRoot: project, capability: 'library-docs' },
    capturedIo(),
  );
  const unknownHostObservations = (
    unknown.observations as Array<{ scope: string; status: string }>
  ).filter(({ scope }) => scope === 'host');
  assert.ok(unknownHostObservations.length > 0);
  assert.ok(unknownHostObservations.every(({ status }) => status === 'unknown'));

  const evidence = join(project, 'evidence.json');
  writeFileSync(
    evidence,
    JSON.stringify({ mcp: ['context7'], skills: [], providers: [], apiTools: [] }),
  );
  refreshTools(
    runtime,
    {
      projectRoot: project,
      capability: 'library-docs',
      apply: true,
      host: 'test-host',
      evidenceFile: evidence,
    },
    capturedIo(),
  );

  const context7 = storedRecords(root).find((entry) => entry.id === 'context7-mcp');
  assert.equal(context7?.status, 'detected');
  assert.equal(context7?.scope, 'host');
  assert.equal(context7?.host, 'test-host');
});

test('list hides missing records by default and exposes them with all', () => {
  const { root, runtime, project } = workspace();
  seedInventory(root, {
    schemaVersion: 1,
    records: [record(), record({ id: 'ripgrep', status: 'missing' })],
  });

  assert.equal(listTools(runtime, { projectRoot: project }, capturedIo()).count as number, 1);
  assert.equal(
    listTools(runtime, { projectRoot: project, all: true }, capturedIo()).count as number,
    2,
  );
});

test('record persists a verified user-observed custom tool', () => {
  const { root, runtime, project } = workspace();
  const result = recordTool(
    runtime,
    {
      projectRoot: project,
      id: 'custom-linter',
      capabilities: ['security-scan'],
      command: 'custom-linter',
      status: 'verified',
    },
    capturedIo(),
  );

  assert.equal(result.action, 'recorded');
  const custom = storedRecords(root).find((entry) => entry.id === 'custom-linter');
  assert.equal(custom?.status, 'verified');
  assert.equal(custom?.tier, 'unranked');
  assert.equal(custom?.source, 'user-record');
});

test('missing advertised providers are not confused with an unauthorized runtime', () => {
  const { runtime, project } = workspace();
  const evidence = join(project, 'other-provider-evidence.json');
  writeFileSync(evidence, JSON.stringify({ providers: ['other-vendor'] }));
  const report = refreshTools(
    runtime,
    {
      projectRoot: project,
      capability: 'computer-use',
      host: 'test-host',
      evidenceFile: evidence,
    },
    capturedIo(),
  );

  const provider = (report.observations as Array<{ id: string; status: string }>).find(
    ({ id }) => id === 'anthropic-computer-use',
  );
  assert.equal(provider?.status, 'missing');
});

test('host evidence rejects non-boolean runtime declarations and unknown fields', () => {
  const { root, runtime, project } = workspace();
  const evidence = join(project, 'bad-evidence.json');
  writeFileSync(evidence, JSON.stringify({ authorizedRuntime: 'yes' }));
  assert.throws(
    () =>
      refreshTools(
        runtime,
        {
          projectRoot: project,
          capability: 'library-docs',
          host: 'test-host',
          evidenceFile: evidence,
          apply: true,
        },
        capturedIo(),
      ),
    /authorizedRuntime must be a boolean/,
  );
  assert.equal(existsSync(inventoryPath(root)), false);

  writeFileSync(evidence, JSON.stringify({ mcp: ['context7'], token: 'not-allowed' }));
  assert.throws(
    () =>
      refreshTools(
        runtime,
        {
          projectRoot: project,
          capability: 'library-docs',
          host: 'test-host',
          evidenceFile: evidence,
        },
        capturedIo(),
      ),
    /unknown fields/,
  );
});

test('record rejects invalid status before creating inventory', () => {
  const { root, runtime, project } = workspace();
  assert.throws(
    () =>
      recordTool(
        runtime,
        {
          projectRoot: project,
          id: 'custom-linter',
          capabilities: ['security-scan'],
          status: 'always' as 'verified',
        },
        capturedIo(),
      ),
    /Tool status must be detected, verified, missing, or degraded/,
  );
  assert.equal(existsSync(inventoryPath(root)), false);
});

test('unsupported or corrupt inventory is never overwritten during apply', () => {
  const { root, runtime, project } = workspace();
  const previous = 'schemaVersion: 99\nrecords: []\n';
  seedInventory(root, previous);
  assert.throws(
    () =>
      refreshTools(
        runtime,
        { projectRoot: project, capability: 'content-search', apply: true },
        capturedIo(),
        { resolveCommand: () => '/opt/rg' },
      ),
    /Tool inventory schemaVersion must be 1/,
  );
  assert.equal(readFileSync(inventoryPath(root), 'utf8'), previous);
});
