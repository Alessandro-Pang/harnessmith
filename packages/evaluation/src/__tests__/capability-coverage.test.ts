import assert from 'node:assert/strict';
import { test } from 'vitest';
import { evaluateCapabilityCoverage } from '../contracts/capability-coverage.js';

test('capability coverage keeps unmeasured capabilities visible without fabricating coverage', () => {
  const report = evaluateCapabilityCoverage([]);
  assert.equal(report.required.length, 16);
  assert.deepEqual(report.covered, ['backup-restore-sync', 'audit-trail']);
  // The two former gaps now bind catalog host scenarios; without attested records they remain
  // inconclusive, never covered.
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.unsupported, ['host-event-delivery']);
  assert.ok(report.inconclusive.includes('tools-inventory-selection'));
  assert.ok(report.inconclusive.includes('authorization-precedence-boundary'));
  assert.ok(report.inconclusive.includes('memory-typed-capture'));
  assert.ok(report.inconclusive.includes('installation-activation'));
  assert.equal(report.missing.length + report.inconclusive.length > 0, true);
});
