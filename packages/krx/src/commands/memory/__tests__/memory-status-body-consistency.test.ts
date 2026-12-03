import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo, elementAt } from '../../../__tests__/helpers/harness.js';
import { bulkSeedDocuments, storageFixture } from '../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../cli.js';
import { memoryStatus } from '../../../lib/memory/capture/capture-status.js';

/**
 * `memory status` must compare the consistency check's examined rows against
 * the real document total: a 257-document store whose last body is missing is
 * valid:false, and an exhausted consistency budget is disclosed through
 * diagnostics instead of a fake healthy report.
 */
test('status fails closed when a body beyond the first 256 rows is missing', () => {
  const fixture = storageFixture();
  const inputs = bulkSeedDocuments(fixture, 257);
  const last = inputs[256];
  assert.ok(last);
  assert.equal(memoryStatus(fixture.runtime, fixture.projectRoot).valid, true);
  rmSync(join(fixture.memoryRoot, last.metadata.bodyPath));
  const report = memoryStatus(fixture.runtime, fixture.projectRoot);
  assert.equal(report.storageState, 'managed');
  assert.equal(report.valid, false);
  assert.deepEqual(report.bodyConsistency, { examined: 257, total: 257, complete: true });
  assert.ok(report.diagnostics.some((d) => d.reasonCode === 'body-inconsistent'));
  const io = capturedIo();
  assert.equal(
    runCli(['memory', 'status', fixture.projectRoot, '--json'], { runtime: fixture.runtime, io }),
    1,
  );
  const cliReport = JSON.parse(elementAt(io.logs, 0)) as { valid: boolean };
  assert.equal(cliReport.valid, false);
});

test('status stays valid for a healthy store larger than one consistency page', () => {
  const fixture = storageFixture();
  bulkSeedDocuments(fixture, 257);
  const report = memoryStatus(fixture.runtime, fixture.projectRoot);
  assert.equal(report.valid, true);
  assert.deepEqual(report.bodyConsistency, { examined: 257, total: 257, complete: true });
  const io = capturedIo();
  assert.equal(
    runCli(['memory', 'status', fixture.projectRoot, '--json'], { runtime: fixture.runtime, io }),
    0,
  );
});

test('status discloses an exhausted consistency budget as valid:false with diagnostics', {
  timeout: 120_000,
}, () => {
  const fixture = storageFixture();
  // One row beyond the 10 000-row consistency budget; every seeded body is
  // genuinely consistent, so only the incomplete coverage may fail the report.
  bulkSeedDocuments(fixture, 10_001, (index) =>
    index === 0 ? { status: 'active' } : { status: 'archived' },
  );
  const report = memoryStatus(fixture.runtime, fixture.projectRoot);
  assert.equal(report.storageState, 'managed');
  assert.equal(report.valid, false);
  assert.deepEqual(report.bodyConsistency, { examined: 10_000, total: 10_001, complete: false });
  const diagnostic = report.diagnostics.find((d) => d.reasonCode === 'body-consistency-incomplete');
  assert.ok(diagnostic, 'an incomplete consistency check must be diagnosed');
  assert.match(diagnostic.message, /10000\/10001/u);
  assert.ok(diagnostic.nextAction);
  const io = capturedIo();
  assert.equal(
    runCli(['memory', 'status', fixture.projectRoot, '--json'], { runtime: fixture.runtime, io }),
    1,
  );
});
