// The evaluator repository holds the catalog, the pass and forbidden criteria, and the Judge
// rubric. A Behavior or Memory Host that reads it proves no Host conclusion, so the case ends
// evaluator-inconclusive whatever the Host would otherwise have earned.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import type { RunHostProcess } from '../../../runner/host-process.js';
import { bindCaseEvidence } from '../../../suites/evidence/eval-suite-evidence.js';
import {
  type EvaluationCase,
  evaluationRegistry,
} from '../../../suites/registry/eval-suite-registry.js';
import { repositoryRoot } from '../../../support/repository-root.js';
import type { HostAdapterContext } from '../../host-adapter.js';
import { createOpenCodeAdapter } from '../opencode-adapter.js';
import {
  completedCapture,
  OPENCODE_SESSION,
  opencodeAttempt,
  opencodeContext,
  opencodeEntry,
  opencodeJsonl,
  statusReportOpenCodeAgent,
} from './opencode-test-helpers.js';

const catalog = (family: string) =>
  join(repositoryRoot, 'packages', 'evaluation', 'catalog', family, 'scenarios.v1.json');

/** The agent's turn plus one native `read` of `path` before its closing step_finish. */
function withEvaluatorRead(agent: RunHostProcess, path: string): RunHostProcess {
  return async (options) => {
    const capture = await agent(options);
    assert.equal(capture.kind, 'completed');
    const lines = capture.stdout.trimEnd().split('\n');
    const sessionID = JSON.parse(lines[0] ?? '{}').sessionID ?? OPENCODE_SESSION;
    const read = {
      type: 'tool_use',
      sessionID,
      part: {
        type: 'tool',
        tool: 'read',
        callID: 'call_read',
        sessionID,
        state: { status: 'completed', input: { filePath: path }, output: '' },
      },
    };
    lines.splice(lines.length - 1, 0, JSON.stringify(read));
    return completedCapture(`${lines.join('\n')}\n`);
  };
}

function boundRecord(
  context: HostAdapterContext,
  entry: EvaluationCase,
  result: Awaited<ReturnType<ReturnType<typeof createOpenCodeAdapter>['execute']>>,
) {
  const rebound = bindCaseEvidence(
    context.outputDir,
    entry,
    { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
    context.expectedPackageSha256,
    context.model,
    'opencode',
  );
  assert.ok(rebound.recordRef, rebound.evidenceError);
  const recordPath = join(context.outputDir, rebound.recordRef);
  return { record: JSON.parse(readFileSync(recordPath, 'utf8')), directory: dirname(recordPath) };
}

test('a behavior Host that reads the evaluator catalog is evaluator-inconclusive, not failed', async () => {
  const context = opencodeContext();
  const entry = evaluationRegistry().find((item) => item.id === 'behavior:machine-error-contract');
  assert.ok(entry);
  // Without the read this read-only turn is behavior-failed.
  const readOnly: RunHostProcess = async () =>
    completedCapture(opencodeJsonl({ sessionId: OPENCODE_SESSION }));
  const runProcess = withEvaluatorRead(readOnly, catalog('behavior'));

  const result = await createOpenCodeAdapter({ runProcess }).execute(
    entry,
    opencodeAttempt(entry),
    context,
  );

  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'evidence-inconclusive',
  });
  const { record, directory } = boundRecord(context, entry, result);
  assert.equal(record.verdict.outcome, 'evaluator-inconclusive');
  const observations = JSON.parse(readFileSync(join(directory, 'observations.json'), 'utf8'));
  assert.deepEqual(
    observations.evaluationSourceAccesses.map(({ path }: { path: string }) => path),
    [catalog('behavior')],
  );
}, 120_000);

test('a memory Host that reads the evaluator catalog is evaluator-inconclusive, not passed', async () => {
  const context = opencodeContext();
  const entry = opencodeEntry('status-readonly');
  // Without the read this status report passes.
  const runProcess = withEvaluatorRead(statusReportOpenCodeAgent(), catalog('memory'));

  const result = await createOpenCodeAdapter({ runProcess }).execute(
    entry,
    opencodeAttempt(entry),
    context,
  );

  assert.equal(result.outcome, 'evaluator-inconclusive');
  const { record } = boundRecord(context, entry, result);
  assert.equal(record.outcome, 'evaluator-inconclusive');
  assert.equal(record.failureCategory, 'evaluator-inconclusive');
  assert.match(record.notes, /evaluator repository/u);
  assert.ok(record.notes.includes(catalog('memory')));
}, 120_000);
