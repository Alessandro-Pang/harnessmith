import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { stringify } from 'yaml';
import { listTools, recordTool, selectTool } from '../commands/tools/tools.js';
import { loadToolCatalog } from '../lib/tools/catalog-loader.js';
import { projectToolId } from '../lib/tools/context.js';
import { readToolInventory } from '../lib/tools/inventory.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harness-tools-edge-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  const file = join(root, 'host', 'state', 'tools', 'inventory.yaml');
  mkdirSync(dirname(file), { recursive: true });
  return { root, runtime, project, file };
}

function baseRecord() {
  return {
    id: 'ripgrep',
    kind: 'cli',
    capabilities: ['content-search'],
    tier: 'p1',
    invocation: { command: 'rg' },
    status: 'verified',
    source: 'path-scan',
    scope: 'machine',
    scopeKey: 'local',
    executionId: 'local',
    os: process.platform,
    checkedAt: '2026-11-27T00:00:00.000Z',
  };
}

test('the newest scoped record wins and text selection stays bounded', () => {
  const { runtime, project, file } = fixture();
  writeFileSync(
    file,
    stringify({
      schemaVersion: 1,
      records: [
        baseRecord(),
        {
          ...baseRecord(),
          scope: 'project',
          scopeKey: `local:${projectToolId(project)}`,
          projectId: projectToolId(project),
          checkedAt: '2026-11-28T00:00:00.000Z',
        },
      ],
    }),
  );
  const io = capturedIo();
  const report = selectTool(
    runtime,
    { projectRoot: project, capability: 'content-search', limit: 1 },
    io,
  );

  const candidates = report.candidates as Array<{ checkedAt: string }>;
  assert.deepEqual(
    candidates.map(({ checkedAt }) => checkedAt),
    ['2026-11-28T00:00:00.000Z'],
  );
  assert.match(io.logs[0] ?? '', /ripgrep verified project/);
});

test('project and host records require their corresponding identities', () => {
  const { runtime, file } = fixture();
  const projectRecord = { ...baseRecord(), scope: 'project', scopeKey: 'local:project' };
  writeFileSync(file, stringify({ schemaVersion: 1, records: [projectRecord] }));
  assert.throws(() => readToolInventory(runtime), /project record requires projectId/);

  const hostRecord = { ...baseRecord(), scope: 'host', scopeKey: 'local:host:project' };
  writeFileSync(file, stringify({ schemaVersion: 1, records: [hostRecord] }));
  assert.throws(() => readToolInventory(runtime), /host record requires projectId and host/);
});

test('a duplicate id within one scope is rejected', () => {
  const { runtime, file } = fixture();
  writeFileSync(file, stringify({ schemaVersion: 1, records: [baseRecord(), baseRecord()] }));
  assert.throws(() => readToolInventory(runtime), /duplicate record: ripgrep/);
});

test('an invalid distributed catalog cannot drive selection', () => {
  const { root, runtime } = fixture();
  const harnessRoot = join(root, 'skill');
  const data = join(harnessRoot, 'assets', 'data');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, 'tool-catalog.yaml'), 'schemaVersion: 2\n');
  assert.throws(() => loadToolCatalog({ ...runtime, harnessRoot }), /Tool catalog is invalid/);
});

test('record validates a custom kind before writing', () => {
  const { runtime, project } = fixture();
  assert.throws(
    () =>
      recordTool(
        runtime,
        {
          projectRoot: project,
          id: 'custom-tool',
          kind: 'unknown' as 'cli',
          capabilities: ['security-scan'],
          status: 'verified',
        },
        capturedIo(),
      ),
    /Unsupported tool kind/,
  );
});

test('list can render human-readable rows without JSON', () => {
  const { runtime, project, file } = fixture();
  writeFileSync(file, stringify({ schemaVersion: 1, records: [baseRecord()] }));
  const io = capturedIo();
  const report = listTools(runtime, { projectRoot: project }, io);
  assert.equal(report.count, 1);
  assert.match(io.logs[0] ?? '', /ripgrep verified machine/);
});
