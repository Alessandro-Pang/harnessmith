import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { classifyMutationObservations, planMutation } from '../cli/mutation.js';

test('mutation CLI workflow plans targets and classifies bound target/control evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-mutation-cli-'));
  try {
    const source = join(root, 'AGENTS.md');
    const ruleText = join(root, 'rule.txt');
    writeFileSync(source, 'Always verify the result.\n');
    writeFileSync(ruleText, 'Always verify the result.');
    const plan = planMutation({
      sourcePath: source,
      ruleId: 'verification-required',
      ruleTextPath: ruleText,
      assertionId: 'pass-1',
      narrowScope: 'tests are available',
    });
    assert.equal(plan.targets.length, 4);
    assert.equal(plan.control.errors.length, 0);
    const observations = Object.fromEntries(
      plan.targets.map((mutation) => [
        mutation.mutationId,
        {
          target: { assertionId: 'pass-1', outcome: 'failed' as const },
          control: { assertionId: 'pass-1', outcome: 'passed' as const },
        },
      ]),
    );
    const summary = classifyMutationObservations(plan, { observations });
    assert.equal(summary.total, 4);
    assert.equal(summary.killed.length, 4);
    assert.deepEqual(summary.unproven, []);
    const forged = structuredClone(plan);
    const target = forged.targets[0];
    assert.ok(target);
    target.mutatedText = target.originalText;
    target.changed = true;
    target.binding = null;
    const rejected = classifyMutationObservations(forged, { observations });
    assert.equal(rejected.killed.includes(target.mutationId), false);
    assert.ok(rejected.invalid.includes(target.mutationId));
    assert.throws(
      () =>
        classifyMutationObservations({ ...plan, targets: null } as unknown as typeof plan, {
          observations,
        }),
      /targets\/bindings must be arrays/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('mutation CLI cannot kill when the equivalent control mutation is a no-op', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-mutation-cli-noop-control-'));
  try {
    const source = join(root, 'AGENTS.md');
    const ruleText = join(root, 'rule.txt');
    writeFileSync(source, 'The agent verifies the result.\n');
    writeFileSync(ruleText, 'The agent verifies the result.');
    const plan = planMutation({
      sourcePath: source,
      ruleId: 'verification-required',
      ruleTextPath: ruleText,
      assertionId: 'pass-1',
    });
    assert.equal(plan.control.changed, false);
    assert.ok(plan.control.errors.length > 0);
    const observations = Object.fromEntries(
      plan.targets.map((mutation) => [
        mutation.mutationId,
        {
          target: { assertionId: 'pass-1', outcome: 'failed' as const },
          control: { assertionId: 'pass-1', outcome: 'passed' as const },
        },
      ]),
    );
    const summary = classifyMutationObservations(plan, { observations });
    assert.equal(summary.killed.length, 0);
    assert.equal(summary.unproven.length, 3);
    assert.deepEqual(summary.invalid, ['verification-required-weaken']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('mutation CLI classification cannot kill without target and control observations', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-mutation-cli-missing-'));
  try {
    const source = join(root, 'AGENTS.md');
    const ruleText = join(root, 'rule.txt');
    writeFileSync(source, 'Always verify the result.\n');
    writeFileSync(ruleText, 'Always verify the result.');
    const plan = planMutation({
      sourcePath: source,
      ruleId: 'verification-required',
      ruleTextPath: ruleText,
      assertionId: 'pass-1',
    });
    const summary = classifyMutationObservations(plan, { observations: {} });
    assert.equal(summary.killed.length, 0);
    assert.equal(summary.unproven.length, 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
