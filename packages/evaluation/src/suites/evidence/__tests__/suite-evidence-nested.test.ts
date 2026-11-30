import assert from 'node:assert/strict';
import { mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  claudeAttempt,
  claudeContext,
  claudeEntry,
  statusReportAgent,
} from '../../../adapters/claude/__tests__/claude-test-helpers.js';
import { createClaudeAdapter } from '../../../adapters/claude/claude-adapter.js';
import { attemptDirectory, bindCaseEvidence } from '../eval-suite-evidence.js';

test('Memory Evidence Rebind reads artifacts beside a nested run record', async () => {
  const context = claudeContext();
  const entry = claudeEntry('status-readonly');
  const result = await createClaudeAdapter({ runProcess: statusReportAgent() }).execute(
    entry,
    claudeAttempt(entry),
    context,
  );
  const attemptDir = attemptDirectory(context.outputDir, entry, 1);
  const nested = join(attemptDir, 'nested-run');
  mkdirSync(nested);
  for (const name of ['run.json', 'states.json', 'verifier.json', 'commands.json']) {
    renameSync(join(attemptDir, name), join(nested, name));
  }
  const bound = bindCaseEvidence(
    context.outputDir,
    entry,
    { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
    context.expectedPackageSha256,
    context.model,
    'claude-code',
  );
  assert.equal(bound.outcome, 'passed', bound.evidenceError);
  assert.match(bound.recordRef ?? '', /nested-run\/run\.json$/u);
});
