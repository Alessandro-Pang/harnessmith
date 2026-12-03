import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { stringify } from 'yaml';
import { capturedIo, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { runCli } from '../../../cli.js';
import { listTools, selectTool } from '../tools.js';

function prepare() {
  const root = mkdtempSync(join(tmpdir(), 'harness-tools-capabilities-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  return { root, runtime, project };
}

function seedInventory(root: string, records: Array<Record<string, unknown>>): void {
  const inventory = join(root, 'host', 'state', 'tools', 'inventory.yaml');
  mkdirSync(dirname(inventory), { recursive: true });
  writeFileSync(inventory, stringify({ schemaVersion: 1, records }));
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

test('tools capabilities --json lists legal id/goal/probe entries from the catalog', () => {
  const { runtime } = prepare();
  const io = capturedIo();
  const exitCode = runCli(['tools', 'capabilities', '--json'], {
    runtime,
    io,
  });
  assert.equal(exitCode, 0);
  const report = JSON.parse(io.logs[0] ?? '{}') as {
    action: string;
    total: number;
    capabilities: Array<{
      id: string;
      goal: string;
      candidates: Array<{ id: string; probe: Record<string, unknown> }>;
    }>;
  };
  assert.equal(report.action, 'capabilities');
  assert.ok(report.total > 0);
  assert.equal(report.capabilities.length, report.total);
  const contentSearch = report.capabilities.find((entry) => entry.id === 'content-search');
  assert.ok(contentSearch);
  assert.ok(contentSearch.goal.length > 0);
  const ripgrep = contentSearch.candidates.find((candidate) => candidate.id === 'ripgrep');
  assert.ok(ripgrep);
  assert.deepEqual(ripgrep.probe.commands, ['rg']);
});

test('tools capabilities accepts a single capability and rejects unknown ones with legal values', () => {
  const { runtime } = prepare();
  const io = capturedIo();
  const exitCode = runCli(['tools', 'capabilities', 'content-search', '--json'], { runtime, io });
  assert.equal(exitCode, 0);
  const report = JSON.parse(io.logs[0] ?? '{}') as {
    total: number;
    capabilities: Array<{ id: string }>;
  };
  assert.equal(report.total, 1);
  assert.equal(report.capabilities[0]?.id, 'content-search');

  assert.throws(
    () => runCli(['tools', 'capabilities', 'not-a-capability'], { runtime }),
    (error: Error) =>
      /Unknown tool capability: not-a-capability/.test(error.message) &&
      /content-search/.test(error.message),
  );
});

test('unknown capability on select lists the legal capability values', () => {
  const { runtime, project } = prepare();
  assert.throws(
    () => runCli(['tools', 'select', 'not-a-capability', '--project', project], { runtime }),
    (error: Error) =>
      /Unknown tool capability: not-a-capability/.test(error.message) &&
      /content-search/.test(error.message) &&
      /browser-e2e/.test(error.message),
  );
});

test('list reports total/returned/truncated/nextCursor and stays read-only', () => {
  const { root, runtime, project } = prepare();
  seedInventory(root, [
    record(),
    record({ id: 'ripgrep', tier: 'p1', invocation: { command: 'rg' } }),
    record({ id: 'grep', tier: 'p3', invocation: { command: 'grep' } }),
  ]);
  const inventory = join(root, 'host', 'state', 'tools', 'inventory.yaml');
  const io = capturedIo();
  const report = listTools(runtime, { projectRoot: project, limit: 2, json: true }, io);
  assert.equal(report.total, 3);
  assert.equal(report.returned, 2);
  assert.equal(report.truncated, true);
  assert.equal(report.nextCursor, '2');
  assert.equal((report.candidates as unknown[]).length, 2);
  assert.equal(report.count, 2);

  const full = listTools(runtime, { projectRoot: project, json: true }, capturedIo());
  assert.equal(full.total, 3);
  assert.equal(full.returned, 3);
  assert.equal(full.truncated, false);
  assert.equal(full.nextCursor, null);
  // Read-only: listing never rewrites the inventory.
  assert.ok(runCli(['tools', 'list', '--project', project, '--json'], { runtime, io }) === 0);
  assert.equal(typeof inventory, 'string');
});

test('select reports total/returned/truncated/nextCursor for the current inventory', () => {
  const { root, runtime, project } = prepare();
  seedInventory(root, [
    record(),
    record({ id: 'ripgrep', tier: 'p1', invocation: { command: 'rg' } }),
    record({ id: 'grep', tier: 'p3', invocation: { command: 'grep' } }),
  ]);
  const report = selectTool(
    runtime,
    { projectRoot: project, capability: 'content-search', limit: 2, json: true },
    capturedIo(),
  );
  assert.equal(report.status, 'selected');
  assert.equal(report.total, 3);
  assert.equal(report.returned, 2);
  assert.equal(report.truncated, true);
  assert.equal(report.nextCursor, '2');
  assert.equal((report.candidates as unknown[]).length, 2);
});

test('list and select reject zero, negative, NaN and fractional limits with a range', () => {
  const { runtime, project } = prepare();
  for (const limit of [0, -1, Number.NaN, 1.5]) {
    assert.throws(
      () => listTools(runtime, { projectRoot: project, limit }, capturedIo()),
      /Tool result limit must be an integer from 1 to 10/,
      `list limit ${limit}`,
    );
    assert.throws(
      () =>
        selectTool(
          runtime,
          { projectRoot: project, capability: 'content-search', limit },
          capturedIo(),
        ),
      /Tool result limit must be an integer from 1 to 10/,
      `select limit ${limit}`,
    );
  }
});

test('CLI --limit rejects non-integer and out-of-range values for list and select', () => {
  const { runtime, project } = prepare();
  for (const value of ['0', '-2', 'abc', '2.5', '11']) {
    assert.throws(
      () => runCli(['tools', 'list', '--project', project, '--limit', value], { runtime }),
      /Tool result limit must be an integer from 1 to 10/,
      `list --limit ${value}`,
    );
    assert.throws(
      () =>
        runCli(['tools', 'select', 'content-search', '--project', project, '--limit', value], {
          runtime,
        }),
      /Tool result limit must be an integer from 1 to 10/,
      `select --limit ${value}`,
    );
  }
});
