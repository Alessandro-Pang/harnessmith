import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { stringify } from 'yaml';
import { capturedIo, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { runCli } from '../../../cli.js';

function prepare() {
  const root = mkdtempSync(join(tmpdir(), 'harness-tools-cli-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  const inventory = join(root, 'host', 'state', 'tools', 'inventory.yaml');
  mkdirSync(dirname(inventory), { recursive: true });
  writeFileSync(
    inventory,
    stringify({
      schemaVersion: 1,
      records: [
        {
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
        },
      ],
    }),
  );
  return { root, runtime, project, inventory };
}

test('tools select is available through the CLI as bounded JSON', () => {
  const { runtime, project } = prepare();
  const io = capturedIo();
  const exitCode = runCli(
    ['tools', 'select', 'content-search', '--project', project, '--json', '--limit', '1'],
    {
      runtime,
      io,
    },
  );

  assert.equal(exitCode, 0);
  const report = JSON.parse(io.logs[0] ?? '{}') as {
    action: string;
    status: string;
    candidates: Array<{ id: string }>;
  };
  assert.equal(report.action, 'select');
  assert.equal(report.status, 'selected');
  assert.deepEqual(
    report.candidates.map(({ id }) => id),
    ['ugrep'],
  );
});

test('CLI refresh keeps proposal read-only until apply is explicit', () => {
  const { runtime, project, inventory } = prepare();
  const before = readFileSync(inventory, 'utf8');
  const io = capturedIo();
  const exitCode = runCli(['tools', 'refresh', 'content-search', '--project', project, '--json'], {
    runtime,
    io,
  });

  assert.equal(exitCode, 0);
  const report = JSON.parse(io.logs[0] ?? '{}') as { action: string };
  assert.equal(report.action, 'proposal');
  assert.equal(readFileSync(inventory, 'utf8'), before);
});

test('CLI select rejects an unknown capability', () => {
  const { runtime, project } = prepare();
  assert.throws(
    () => runCli(['tools', 'select', 'not-a-capability', '--project', project], { runtime }),
    /Unknown tool capability: not-a-capability/,
  );
});
