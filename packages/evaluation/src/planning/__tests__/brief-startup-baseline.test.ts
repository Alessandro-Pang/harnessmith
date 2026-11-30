import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';

interface BaselineRow {
  scenario?: 'memory' | 'multi-task';
  activeTasks?: number;
  documents: number;
  dirty: boolean;
  durationMs: number;
  outputBytes: number;
  outputLines: number;
  discoveredMetadata: number;
  discoveredTasks: number;
  fileOpenCalls: number;
  filesystemCalls: {
    openSync: number;
    readFileSync: number;
  } & Record<string, number>;
}

const baseline = JSON.parse(
  readFileSync(
    join(process.cwd(), 'packages/evaluation/catalog/startup/brief-startup-baseline.v1.json'),
    'utf8',
  ),
) as {
  schemaVersion: number;
  kind: string;
  commit: string;
  node: string;
  artifact: { bytes: number; sha256: string };
  packageArtifact: { filename: string; bytes: number; sha256: string; files: number };
  rows: BaselineRow[];
};

test('brief baseline binds the source snapshot, runtime and bundle artifact', () => {
  assert.equal(baseline.schemaVersion, 1);
  assert.equal(baseline.kind, 'brief-startup-baseline');
  assert.match(baseline.commit, /^[a-f0-9]{40}$/);
  assert.match(baseline.node, /^v22\./);
  assert.ok(baseline.artifact.bytes > 0);
  assert.match(baseline.artifact.sha256, /^[a-f0-9]{64}$/);
  assert.equal(baseline.packageArtifact.filename, 'kyrbis-0.9.0.tgz');
  assert.ok(baseline.packageArtifact.bytes > 0 && baseline.packageArtifact.files > 0);
  assert.match(baseline.packageArtifact.sha256, /^[a-f0-9]{64}$/);
});

test('brief baseline contains clean/dirty 1k and 10k cells with measured read calls', () => {
  assert.deepEqual(
    baseline.rows.slice(0, 4).map(({ documents, dirty }) => [documents, dirty]),
    [
      [1000, false],
      [1000, true],
      [10000, false],
      [10000, true],
    ],
  );
  for (const row of baseline.rows) {
    assert.ok(row.durationMs > 0);
    assert.ok(row.outputBytes > 0 && row.outputLines > 0);
    assert.equal(
      row.fileOpenCalls,
      row.filesystemCalls.openSync + row.filesystemCalls.readFileSync,
    );
    assert.ok(row.fileOpenCalls > row.documents);
  }
  for (const row of baseline.rows.slice(0, 4)) {
    assert.equal(row.discoveredMetadata, row.documents + 2);
  }
  const cleanRow = baseline.rows[0];
  const dirtyRow = baseline.rows[2];
  assert.ok(cleanRow && dirtyRow);
  assert.equal(cleanRow.fileOpenCalls, 3095);
  assert.equal(dirtyRow.fileOpenCalls, 30095);
});

test('brief baseline includes a separate multi-task cell', () => {
  const row = baseline.rows.at(-1);
  assert.ok(row);
  assert.equal(row.scenario, 'multi-task');
  assert.equal(row.activeTasks, 2);
  assert.equal(row.discoveredTasks, 2);
  assert.equal(row.documents, 0);
  assert.equal(row.fileOpenCalls, 50);
});
