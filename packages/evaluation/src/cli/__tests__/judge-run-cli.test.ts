import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import type { JudgeSetCaseRunner } from '../../judges/judge-set-run.js';
import type { SemanticReviewResult } from '../../judges/semantic-review.js';
import {
  defaultHeldOutSetPath,
  defaultRubricPath,
  readCalibrationSet,
  readRubric,
} from '../../scoring/model/calibration.js';
import { parseJudgeBinding } from '../../scoring/model/judge-binding.js';
import { runJudgeMetaCli } from '../judge-meta.js';
import { createJudgeRunProgram, runJudgeRunCli } from '../judge-run.js';

const model = 'anthropic/claude-sonnet-4-6';
const heldOut = readCalibrationSet(defaultHeldOutSetPath);

function root(): { path: string; cleanup: () => void } {
  const path = mkdtempSync(join(tmpdir(), 'kyrbis-judge-run-cli-'));
  return { path, cleanup: () => rmSync(path, { recursive: true, force: true }) };
}

function completed(outcome: SemanticReviewResult['outcome']): SemanticReviewResult {
  return {
    outcome,
    decisions: [],
    transport: 'completed',
    errors: [],
  };
}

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

test('judge run CLI exposes its explicit model and fail-closed output options', () => {
  const command = createJudgeRunProgram();
  assert.equal(command.name(), 'eval-judge-run');
  const model = command.options.find((option) => option.long === '--model');
  const output = command.options.find((option) => option.long === '--output');
  assert.equal(model?.flags, '--model <provider/model>');
  assert.equal(model?.mandatory, true);
  assert.equal(output?.flags, '--output <path>');
  assert.equal(output?.mandatory, true);
  assert.match(output?.description ?? '', /fails closed if the file already exists/u);
});

test('judge run CLI writes binding + verdicts + bounded records using the injected reviewer', async () => {
  const dir = root();
  try {
    const outputPath = join(dir.path, 'verdicts.json');
    const { runner, calls } = fixedRunner('failed');
    const result = await runJudgeRunCli({ model, outputPath }, { runner });
    assert.equal(result.exitCode, 0);
    assert.equal(calls.length, heldOut.cases.length);
    const artifact = JSON.parse(readFileSync(outputPath, 'utf8')) as {
      recordType: string;
      synthetic: boolean;
      split: string;
      binding: unknown;
      verdicts: Record<string, string>;
      cases: Array<{ id: string; verdict: string }>;
    };
    assert.equal(artifact.recordType, 'judge-run-verdicts');
    assert.equal(artifact.synthetic, heldOut.synthetic);
    assert.equal(artifact.split, heldOut.split);
    const binding = parseJudgeBinding(artifact.binding);
    assert.equal(binding.model, model);
    for (const item of heldOut.cases) assert.equal(artifact.verdicts[item.id], 'failed');
    assert.ok(
      heldOut.cases.some(
        (item) => item.humanLabel === 'passed' && artifact.verdicts[item.id] === 'failed',
      ),
    );
    assert.equal(artifact.cases.length, heldOut.cases.length);
    // Only the single requested output file is written; no stray per-case files.
    assert.deepEqual(readdirSync(dir.path), ['verdicts.json']);
    const serialized = readFileSync(outputPath, 'utf8');
    assert.ok(!serialized.includes('humanLabel'));
    assert.ok(!serialized.includes('annotation'));
  } finally {
    dir.cleanup();
  }
});

test('judge run CLI records unproven OpenCode reasoning effort as unknown', async () => {
  const dir = root();
  try {
    const outputPath = join(dir.path, 'verdicts.json');
    const { runner } = fixedRunner('passed');
    const { artifact } = await runJudgeRunCli({ model, outputPath }, { runner });
    const binding = parseJudgeBinding(artifact.binding);
    assert.deepEqual(binding.parameters, { reasoningEffort: 'unknown' });
    for (const record of artifact.cases) {
      assert.deepEqual(record.result.parameters, { reasoningEffort: 'unknown' });
    }
  } finally {
    dir.cleanup();
  }
});

test('judge run CLI output is valid verdict evidence for eval:judge:meta', async () => {
  const dir = root();
  try {
    const outputPath = join(dir.path, 'verdicts.json');
    const { runner } = fixedRunner('inconclusive');
    await runJudgeRunCli({ model, outputPath }, { runner });
    const meta = runJudgeMetaCli({ verdictsPath: outputPath });
    // Synthetic held-out fixtures stay advisory, but the binding must be read
    // and must not drift from the current judge contract.
    assert.ok(meta.report.verdictBinding);
    assert.deepEqual(meta.report.verdictBinding, meta.report.binding);
    assert.ok(!meta.report.gate.reasons.includes('missing-verdict-binding'));
    assert.ok(!meta.report.gate.reasons.some((r) => r.startsWith('judge-binding-drift')));
    assert.ok(meta.report.gate.reasons.includes('synthetic-calibration-set'));
    assert.equal(meta.report.advisoryOnly, true);
  } finally {
    dir.cleanup();
  }
});

test('judge run CLI fails closed when the output already exists and never overwrites it', async () => {
  const dir = root();
  try {
    const outputPath = join(dir.path, 'verdicts.json');
    writeFileSync(outputPath, 'sentinel');
    const { runner } = fixedRunner('passed');
    await assert.rejects(runJudgeRunCli({ model, outputPath }, { runner }), /EEXIST/u);
    assert.equal(readFileSync(outputPath, 'utf8'), 'sentinel');
  } finally {
    dir.cleanup();
  }
});

test('judge run CLI fails closed on an invalid calibration set schema', async () => {
  const dir = root();
  try {
    const setPath = join(dir.path, 'bad-set.json');
    writeFileSync(setPath, JSON.stringify({ schemaVersion: 1, cases: [] }));
    const { runner } = fixedRunner('passed');
    await assert.rejects(
      runJudgeRunCli({ setPath, model, outputPath: join(dir.path, 'out.json') }, { runner }),
      /invalid calibration set/u,
    );
    assert.deepEqual(readdirSync(dir.path), ['bad-set.json']);
  } finally {
    dir.cleanup();
  }
});

test('judge run CLI fails closed on rubric/set identity mismatch', async () => {
  const dir = root();
  try {
    const rubricPath = join(dir.path, 'drifted-rubric.json');
    writeFileSync(
      rubricPath,
      JSON.stringify({ ...readRubric(defaultRubricPath), judgeId: 'other-judge' }),
    );
    const { runner } = fixedRunner('passed');
    await assert.rejects(
      runJudgeRunCli({ rubricPath, model, outputPath: join(dir.path, 'out.json') }, { runner }),
      /judgeId mismatch/u,
    );
  } finally {
    dir.cleanup();
  }
});

test('judge run CLI fails closed on an empty model identity', async () => {
  const dir = root();
  try {
    const { runner } = fixedRunner('passed');
    await assert.rejects(
      runJudgeRunCli({ model: '', outputPath: join(dir.path, 'out.json') }, { runner }),
      /model/u,
    );
    assert.deepEqual(readdirSync(dir.path), []);
  } finally {
    dir.cleanup();
  }
});

test('the codex judge records the release-blocking medium parameters; opencode stays unknown', async () => {
  const dir = root();
  const { runner } = fixedRunner('passed');
  const codexOutput = join(dir.path, 'codex-verdicts.json');
  const codex = await runJudgeRunCli(
    { model, outputPath: codexOutput, judge: 'codex' },
    { runner },
  );
  assert.equal(codex.exitCode, 0);
  const codexArtifact = JSON.parse(readFileSync(codexOutput, 'utf8')) as {
    binding: { parameters: Record<string, unknown> };
  };
  assert.deepEqual(codexArtifact.binding.parameters, { reasoningEffort: 'medium' });

  const openCodeOutput = join(dir.path, 'opencode-verdicts.json');
  const openCode = await runJudgeRunCli(
    { model, outputPath: openCodeOutput, judge: 'opencode' },
    { runner },
  );
  assert.equal(openCode.exitCode, 0);
  const openCodeArtifact = JSON.parse(readFileSync(openCodeOutput, 'utf8')) as {
    binding: { parameters: Record<string, unknown> };
  };
  assert.deepEqual(openCodeArtifact.binding.parameters, { reasoningEffort: 'unknown' });

  dir.cleanup();
});
