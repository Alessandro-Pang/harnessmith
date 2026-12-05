import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  type CalibrationSet,
  defaultCalibrationSetPath,
  defaultRubricPath,
  readCalibrationSet,
  readRubric,
} from '../../scoring/model/calibration.js';
import {
  parseJudgeBinding,
  semanticJudgeModelParameters,
} from '../../scoring/model/judge-binding.js';
import { type JudgeSetCaseRunner, runJudgeSet } from '../judge-set-run.js';
import type { SemanticReviewResult } from '../semantic-review.js';

const set = readCalibrationSet(defaultCalibrationSetPath);
const rubric = readRubric(defaultRubricPath);
const model = 'anthropic/claude-sonnet-4-6';

function workspace(): { path: string; cleanup: () => void } {
  const path = mkdtempSync(join(tmpdir(), 'kyrbis-judge-set-run-'));
  return { path, cleanup: () => rmSync(path, { recursive: true, force: true }) };
}

function completed(outcome: SemanticReviewResult['outcome']): SemanticReviewResult {
  return {
    outcome,
    decisions: [
      {
        criterionId: 'c-backup-export',
        status: outcome,
        evidence: [{ ref: 'answer', excerpt: 'backup' }],
        rationale: 'injected reviewer decision',
      },
    ],
    transport: 'completed',
    parameters: { ...semanticJudgeModelParameters },
    errors: [],
  };
}

/** A reviewer that ignores content and always returns the same outcome. */
function fixedRunner(outcome: SemanticReviewResult['outcome']): {
  runner: JudgeSetCaseRunner;
  calls: Array<Parameters<JudgeSetCaseRunner>[0]>;
} {
  const calls: Array<Parameters<JudgeSetCaseRunner>[0]> = [];
  const runner: JudgeSetCaseRunner = async (input) => {
    calls.push(input);
    return completed(outcome);
  };
  return { runner, calls };
}

test('runJudgeSet derives verdicts from the injected reviewer, never from humanLabel', async () => {
  const ws = workspace();
  try {
    // Every humanLabel in the fixture is a real label; the reviewer instead
    // returns "failed" for every case. Verdicts must follow the reviewer only.
    const { runner } = fixedRunner('failed');
    const artifact = await runJudgeSet({ set, rubric, model, workspace: ws.path, runner });
    assert.equal(artifact.recordType, 'judge-run-verdicts');
    assert.equal(artifact.schemaVersion, 1);
    assert.equal(artifact.setId, set.setId);
    assert.equal(artifact.judgeId, set.judgeId);
    assert.equal(artifact.rubricId, rubric.rubricId);
    assert.equal(artifact.split, set.split);
    assert.equal(artifact.synthetic, set.synthetic);
    assert.deepEqual(Object.keys(artifact.verdicts).sort(), set.cases.map((c) => c.id).sort());
    for (const item of set.cases) assert.equal(artifact.verdicts[item.id], 'failed');
    // At least one human-positive case must still be judged "failed": proof the
    // verdict came from the reviewer, not a copy of the human label.
    assert.ok(
      set.cases.some(
        (item) => item.humanLabel === 'passed' && artifact.verdicts[item.id] === 'failed',
      ),
    );
    // The Host did not apply a reasoning-effort flag, so the binding must say unknown.
    const binding = parseJudgeBinding(artifact.binding);
    assert.equal(binding.model, model);
    assert.deepEqual(binding.parameters, { reasoningEffort: 'unknown' });
    assert.equal(binding.judgeId, set.judgeId);
    assert.equal(binding.rubricId, rubric.rubricId);
  } finally {
    ws.cleanup();
  }
});

test('runJudgeSet records bounded per-case results without human labels or annotations', async () => {
  const ws = workspace();
  try {
    const { runner } = fixedRunner('inconclusive');
    const artifact = await runJudgeSet({ set, rubric, model, workspace: ws.path, runner });
    assert.equal(artifact.cases.length, set.cases.length);
    const serialized = JSON.stringify(artifact);
    assert.ok(!serialized.includes('humanLabel'));
    assert.ok(!serialized.includes('annotation'));
    assert.ok(!serialized.includes('annotator'));
    for (const record of artifact.cases) {
      assert.equal(record.verdict, 'inconclusive');
      assert.equal(record.result.outcome, 'inconclusive');
      assert.equal(record.result.transport, 'completed');
      assert.ok(!('humanLabel' in record));
      assert.ok(Array.isArray(record.evidence));
    }
  } finally {
    ws.cleanup();
  }
});

test('runJudgeSet passes only criterion and evidence to the reviewer, once per case', async () => {
  const ws = workspace();
  try {
    const { runner, calls } = fixedRunner('passed');
    await runJudgeSet({ set, rubric, model, workspace: ws.path, runner });
    assert.equal(calls.length, set.cases.length);
    calls.forEach((input, index) => {
      const item = set.cases[index];
      assert.ok(item);
      assert.deepEqual(input.criteria, [item.criterion]);
      assert.deepEqual(input.evidence, item.evidence);
      assert.equal(input.model, model);
      assert.equal(input.workspace, ws.path);
      assert.ok(!('humanLabel' in input));
      assert.ok(!('annotation' in input));
    });
  } finally {
    ws.cleanup();
  }
});

test('runJudgeSet bounds the evidence summary with a digest and a capped preview', async () => {
  const ws = workspace();
  try {
    const longContent = 'x'.repeat(4096);
    const base = set.cases[0];
    assert.ok(base);
    const longSet: CalibrationSet = {
      ...set,
      cases: [{ ...base, evidence: [{ ref: 'answer', content: longContent }] }],
    };
    const { runner } = fixedRunner('passed');
    const artifact = await runJudgeSet({
      set: longSet,
      rubric,
      model,
      workspace: ws.path,
      runner,
    });
    const record = artifact.cases[0];
    assert.ok(record);
    const summary = record.evidence[0];
    assert.ok(summary);
    assert.equal(summary.ref, 'answer');
    assert.equal(summary.bytes, Buffer.byteLength(longContent, 'utf8'));
    assert.equal(summary.sha256, createHash('sha256').update(longContent).digest('hex'));
    assert.ok(Buffer.byteLength(summary.preview, 'utf8') <= 256 + '\n[truncated]'.length);
    assert.ok(summary.preview.endsWith('[truncated]'));
  } finally {
    ws.cleanup();
  }
});

test('runJudgeSet fails closed on rubric/set identity mismatch', async () => {
  const ws = workspace();
  try {
    const { runner } = fixedRunner('passed');
    await assert.rejects(
      runJudgeSet({
        set,
        rubric: { ...rubric, judgeId: 'a-different-judge' },
        model,
        workspace: ws.path,
        runner,
      }),
      /judgeId mismatch/u,
    );
  } finally {
    ws.cleanup();
  }
});

test('runJudgeSet fails closed on an empty or oversized model identity', async () => {
  const ws = workspace();
  try {
    const { runner } = fixedRunner('passed');
    await assert.rejects(
      runJudgeSet({ set, rubric, model: '', workspace: ws.path, runner }),
      /model/u,
    );
    await assert.rejects(
      runJudgeSet({ set, rubric, model: 'm'.repeat(129), workspace: ws.path, runner }),
      /model/u,
    );
  } finally {
    ws.cleanup();
  }
});

test('runJudgeSet fails closed on a relative or missing workspace', async () => {
  const { runner } = fixedRunner('passed');
  await assert.rejects(
    runJudgeSet({ set, rubric, model, workspace: 'relative/path', runner }),
    /workspace/u,
  );
  await assert.rejects(
    runJudgeSet({
      set,
      rubric,
      model,
      workspace: join(tmpdir(), 'kyrbis-does-not-exist-judge-set'),
      runner,
    }),
    /workspace/u,
  );
});

test('runJudgeSet fails closed on an empty case list', async () => {
  const ws = workspace();
  try {
    const { runner } = fixedRunner('passed');
    await assert.rejects(
      runJudgeSet({ set: { ...set, cases: [] }, rubric, model, workspace: ws.path, runner }),
      /case/u,
    );
  } finally {
    ws.cleanup();
  }
});
