import assert from 'node:assert/strict';
import { readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import type { AgentName } from '../../packages/cli/src/adapters/adapter-registry.js';
import { supportedAdapters } from '../../scripts/evaluation/records/eval-fingerprint.js';
import { buildHostCapabilityMatrixReport } from '../../scripts/evaluation/reporting/eval-host-capability-matrix.js';
import {
  candidateArtifact,
  currentFingerprint,
  root,
  run,
  temporaryDirectory,
  writeRun,
} from './run-fixture.js';

function writePassingMatrix(runsDirectory: string, evaluatedAt: string): void {
  const scenarioIds = Object.keys(currentFingerprint().scenarios);
  // A full 48-host x 15-scenario matrix (720 records) exceeds the fixed 512 run-record
  // budget; selection/tie semantics are exercised on a representative multi-host subset
  // that always includes codex (the cell under test).
  const subset: AgentName[] = [
    'codex',
    ...supportedAdapters.filter((adapter) => adapter !== 'codex').slice(0, 7),
  ];
  for (const adapter of subset) {
    for (const scenarioId of scenarioIds) {
      writeRun(runsDirectory, {
        adapter,
        evaluatedAt,
        finishedAt: new Date(Date.parse(evaluatedAt) - 1_000).toISOString(),
        scenarioId,
      });
    }
  }
}

test('matrix report uses the latest evaluated record for each host and scenario cell', () => {
  const runsDirectory = temporaryDirectory();
  const earlier = new Date(Date.now() - 120_000).toISOString();
  const latest = new Date(Date.now() - 60_000).toISOString();
  writePassingMatrix(runsDirectory, earlier);
  writeRun(runsDirectory, {
    adapter: 'codex',
    evaluatedAt: latest,
    finishedAt: new Date(Date.parse(latest) - 1_000).toISOString(),
    outcome: 'behavior-failed',
    runId: 'codex-progressive-disclosure-latest',
    scenarioId: 'progressive-disclosure',
  });

  const report = buildHostCapabilityMatrixReport({ candidateArtifact, runsDirectory });
  const cell = report.cells.find(
    ({ host, capabilityId }) =>
      host === 'codex' && capabilityId === 'high-value-read-only-analysis',
  );

  assert.equal(cell?.status, 'behavior-failed');
  assert.deepEqual(cell?.recordIds, ['codex-progressive-disclosure-latest']);
});

test('matrix report rejects a tied latest evaluatedAt for the same matrix cell', () => {
  const runsDirectory = temporaryDirectory();
  const evaluatedAt = new Date(Date.now() - 60_000).toISOString();
  writePassingMatrix(runsDirectory, evaluatedAt);
  writeRun(runsDirectory, {
    adapter: 'codex',
    evaluatedAt,
    finishedAt: new Date(Date.parse(evaluatedAt) - 1_000).toISOString(),
    runId: 'codex-progressive-disclosure-tied',
    scenarioId: 'progressive-disclosure',
  });

  assert.throws(
    () => buildHostCapabilityMatrixReport({ candidateArtifact, runsDirectory }),
    /ambiguous latest evaluatedAt.*codex\/progressive-disclosure/i,
  );
});

test('release gate fails closed on behavior-only records regardless of timestamp ordering', () => {
  const runsDirectory = temporaryDirectory();
  writeRun(runsDirectory, {
    finishedAt: new Date().toISOString(),
    evaluatedAt: new Date(Date.now() + 60_000).toISOString(),
  });

  const result = run(['gate', '--runs-dir', runsDirectory]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /complete unified evaluation suite record is required/);
  assert.match(result.stderr, /pnpm run eval:codex/);
  assert.doesNotMatch(result.stderr, /stale codex/);
});

test('validator rejects high-confidence credentials in the run record itself', () => {
  const runsDirectory = temporaryDirectory();
  const path = writeRun(runsDirectory);
  const record = JSON.parse(readFileSync(path, 'utf8'));
  record.notes = 'Authorization: Bearer secret-value-that-was-not-redacted';
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);

  const result = run(['validate', '--runs-dir', runsDirectory]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /run\.json failed secret redaction check/);
});

test('validator rejects a non-Bearer high-confidence token in the run record', () => {
  const runsDirectory = temporaryDirectory();
  const path = writeRun(runsDirectory);
  const record = JSON.parse(readFileSync(path, 'utf8'));
  record.notes = ['npm', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_');
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);

  const result = run(['validate', '--runs-dir', runsDirectory]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /run\.json failed secret redaction check/);
});

test('validator rejects an oversized run record before unbounded parsing', () => {
  const runsDirectory = temporaryDirectory();
  const path = writeRun(runsDirectory);
  const record = readFileSync(path);
  writeFileSync(path, Buffer.concat([record, Buffer.alloc(8 * 1024 * 1024, 32)]));

  const result = run(['validate', '--runs-dir', runsDirectory]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /run\.json exceeds the .* record limit/);
});

test('validator reports a run.json symlink as an unsafe record', () => {
  const runsDirectory = temporaryDirectory();
  const path = writeRun(runsDirectory);
  const target = join(runsDirectory, 'record-target.json');
  renameSync(path, target);
  symlinkSync(target, path);

  const result = run(['validate', '--runs-dir', runsDirectory]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /unsafe run record.*run\.json/i);
});

test('validator describes accepted inputs as maintainer-attested record structures', () => {
  const runsDirectory = temporaryDirectory();
  writeRun(runsDirectory);

  const result = run(['validate', '--runs-dir', runsDirectory]);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Validated 1 maintainer-attested host evaluation record structure/);
  assert.doesNotMatch(result.stdout, /real host/i);
});

test('architecture describes structural attestation instead of real-host evidence verification', () => {
  const architecture = readFileSync(
    join(root, 'apps', 'docs', 'site', 'zh', 'concepts', 'architecture.md'),
    'utf8',
  );

  assert.match(architecture, /maintainer-attested record structure/i);
  assert.doesNotMatch(architecture, /真实宿主证据校验/);
});
