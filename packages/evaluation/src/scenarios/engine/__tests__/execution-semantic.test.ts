import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  type CalibrationSet,
  defaultHeldOutSetPath,
  defaultRubricPath,
  readCalibrationSet,
  readRubric,
} from '../../../scoring/model/calibration.js';
import {
  computeJudgeBinding,
  semanticJudgeModelParameters,
} from '../../../scoring/model/judge-binding.js';
import { defaultMetaEvalPolicy, runJudgeMetaEvaluation } from '../../../scoring/model/meta-eval.js';
import type { JudgeOutcome } from '../../../scoring/model/semantic-judge.js';

async function loadSemanticModule() {
  return (await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../execution-semantic.mjs'
  )) as {
    applySemanticDecisions: (
      result: {
        outcome: string;
        decisions: Array<{ criterionId: string; status: string }>;
      },
      evaluation: { passValues: Array<boolean | null>; forbiddenValues: Array<boolean | null> },
    ) => void;
    resolveJudgeCalibration: (context: { model: string }) => Promise<{
      releaseBlocking: boolean;
      reasons: string[];
    }>;
    reviewScenarioAssertions: (
      context: {
        model: string;
        scenarioId: string;
        repo?: string;
        recordDir?: string;
        runJudge?: (input: {
          criteria: Array<{ evidenceRefs: string[] }>;
          evidence: Array<{ ref: string; content: string }>;
        }) => Promise<{
          outcome: 'passed';
          decisions: [];
          transport: 'completed';
          errors: [];
        }>;
      },
      turns: { everyTurnCompleted: boolean },
      artifacts: {
        observationArtifact: {
          semanticReviewRequests?: Array<{ assertionId: string; criterion: string }>;
          semanticReviewResult?: unknown;
          assertionResults?: unknown;
        };
        evidenceComplete: boolean;
        transcript?: string;
        diffArtifact?: string;
        finalResponse?: string;
      },
      evaluation: {
        passValues: Array<boolean | null>;
        forbiddenValues: Array<boolean | null>;
        details: string[];
      },
      observationsText: string,
    ) => Promise<{ semanticReviewResult: { outcome: string } | null; observationsText: string }>;
  };
}

async function withJudgeEnv<T>(
  reportPath: string | null,
  verdictsPath: string | null,
  run: () => Promise<T> | T,
): Promise<T> {
  const previousReport = process.env.KYRBIS_JUDGE_META_REPORT;
  const previousVerdicts = process.env.KYRBIS_JUDGE_VERDICTS;
  if (reportPath === null) delete process.env.KYRBIS_JUDGE_META_REPORT;
  else process.env.KYRBIS_JUDGE_META_REPORT = reportPath;
  if (verdictsPath === null) delete process.env.KYRBIS_JUDGE_VERDICTS;
  else process.env.KYRBIS_JUDGE_VERDICTS = verdictsPath;
  try {
    return await run();
  } finally {
    if (previousReport === undefined) delete process.env.KYRBIS_JUDGE_META_REPORT;
    else process.env.KYRBIS_JUDGE_META_REPORT = previousReport;
    if (previousVerdicts === undefined) delete process.env.KYRBIS_JUDGE_VERDICTS;
    else process.env.KYRBIS_JUDGE_VERDICTS = previousVerdicts;
  }
}

test('semantic decisions only fill null assertion values when explicitly applied', async () => {
  const { applySemanticDecisions } = await loadSemanticModule();
  const evaluation = { passValues: [null, true, false], forbiddenValues: [null] };
  applySemanticDecisions(
    {
      outcome: 'passed',
      decisions: [
        { criterionId: 'pass-1', status: 'passed' },
        { criterionId: 'pass-2', status: 'failed' },
        { criterionId: 'pass-3', status: 'passed' },
        { criterionId: 'forbidden-1', status: 'failed' },
      ],
    },
    evaluation,
  );
  assert.deepEqual(evaluation.passValues, [true, true, false]);
  assert.deepEqual(evaluation.forbiddenValues, [false]);
});

test('without a calibration report the judge stays advisory-only', async () => {
  const { resolveJudgeCalibration } = await loadSemanticModule();
  const calibration = await withJudgeEnv(null, null, () =>
    resolveJudgeCalibration({ model: 'gpt-5.6-sol' }),
  );
  assert.equal(calibration.releaseBlocking, false);
  assert.deepEqual(calibration.reasons, ['judge-calibration-report-missing']);
});

test('synthetic calibration evidence cannot authorize release-blocking judge decisions', async () => {
  const { resolveJudgeCalibration } = await loadSemanticModule();
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-exec-semantic-synthetic-'));
  try {
    const set = readCalibrationSet(defaultHeldOutSetPath);
    const verdicts = Object.fromEntries(set.cases.map((item) => [item.id, item.humanLabel]));
    const report = runJudgeMetaEvaluation(set, verdicts);
    const reportPath = join(root, 'report.json');
    const verdictsPath = join(root, 'verdicts.json');
    writeFileSync(reportPath, JSON.stringify(report));
    writeFileSync(verdictsPath, JSON.stringify({ verdicts }));
    const calibration = await withJudgeEnv(reportPath, verdictsPath, () =>
      resolveJudgeCalibration({ model: 'gpt-5.6-sol' }),
    );
    assert.equal(calibration.releaseBlocking, false);
    assert.ok(calibration.reasons.includes('synthetic-calibration-set'));
    assert.ok(calibration.reasons.includes('judge-meta-gate-not-passed'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a verified non-synthetic calibration bound to the run model authorizes decisions', async () => {
  const { resolveJudgeCalibration } = await loadSemanticModule();
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-exec-semantic-real-'));
  try {
    const heldOut = readCalibrationSet(defaultHeldOutSetPath);
    const rubric = readRubric(defaultRubricPath);
    const set: CalibrationSet = { ...heldOut, synthetic: false };
    const setPath = join(root, 'set.json');
    writeFileSync(setPath, JSON.stringify(set));
    const binding = computeJudgeBinding({
      set,
      rubric,
      model: 'gpt-5.6-sol',
      parameters: semanticJudgeModelParameters,
    });
    const verdicts: Record<string, JudgeOutcome> = Object.fromEntries(
      set.cases.map((item) => [item.id, item.humanLabel]),
    );
    const report = runJudgeMetaEvaluation(set, verdicts, defaultMetaEvalPolicy, {
      rubric,
      verdictBinding: binding,
    });
    const reportPath = join(root, 'report.json');
    const verdictsPath = join(root, 'verdicts.json');
    writeFileSync(reportPath, JSON.stringify(report));
    writeFileSync(verdictsPath, JSON.stringify({ binding, verdicts }));
    process.env.KYRBIS_JUDGE_SET = setPath;
    try {
      const authorized = await withJudgeEnv(reportPath, verdictsPath, () =>
        resolveJudgeCalibration({ model: 'gpt-5.6-sol' }),
      );
      assert.deepEqual(authorized.reasons, []);
      assert.equal(authorized.releaseBlocking, true);
      const wrongModel = await withJudgeEnv(reportPath, verdictsPath, () =>
        resolveJudgeCalibration({ model: 'another-model' }),
      );
      assert.equal(wrongModel.releaseBlocking, false);
      assert.ok(wrongModel.reasons.includes('judge-model-mismatch'));
      const highBinding = computeJudgeBinding({
        set,
        rubric,
        model: 'gpt-5.6-sol',
        parameters: { reasoningEffort: 'high' },
      });
      const highReport = runJudgeMetaEvaluation(set, verdicts, defaultMetaEvalPolicy, {
        rubric,
        verdictBinding: highBinding,
      });
      const highReportPath = join(root, 'high-report.json');
      const highVerdictsPath = join(root, 'high-verdicts.json');
      writeFileSync(highReportPath, JSON.stringify(highReport));
      writeFileSync(highVerdictsPath, JSON.stringify({ binding: highBinding, verdicts }));
      const wrongParameters = await withJudgeEnv(highReportPath, highVerdictsPath, () =>
        resolveJudgeCalibration({ model: 'gpt-5.6-sol' }),
      );
      assert.equal(wrongParameters.releaseBlocking, false);
      assert.ok(wrongParameters.reasons.includes('judge-parameters-mismatch'));
    } finally {
      delete process.env.KYRBIS_JUDGE_SET;
    }
    // Without the real-set override the default synthetic held-out fixture
    // keeps the judge advisory-only.
    const defaultSet = await withJudgeEnv(reportPath, verdictsPath, () =>
      resolveJudgeCalibration({ model: 'gpt-5.6-sol' }),
    );
    assert.equal(defaultSet.releaseBlocking, false);
    assert.ok(defaultSet.reasons.includes('judge-binding-drift:calibrationSetSha256'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('incomplete host evidence keeps semantic review inconclusive without judge authority', async () => {
  const { reviewScenarioAssertions } = await loadSemanticModule();
  const artifacts = {
    observationArtifact: {
      semanticReviewRequests: [
        { assertionId: 'pass-1', criterion: 'The state supports the claim.' },
      ],
    },
    evidenceComplete: true,
  };
  const evaluation = { passValues: [null], forbiddenValues: [], details: [] as string[] };
  const review = await withJudgeEnv(null, null, () =>
    reviewScenarioAssertions(
      { model: 'gpt-5.6-sol', scenarioId: 'semantic-fixture' },
      { everyTurnCompleted: false },
      artifacts,
      evaluation,
      '{}\n',
    ),
  );
  assert.equal(review.semanticReviewResult?.outcome, 'inconclusive');
  assert.deepEqual(evaluation.passValues, [null]);
  assert.deepEqual(evaluation.forbiddenValues, []);
});

test('the final agent message is extracted without tool-output noise', async () => {
  const { extractFinalAgentMessage } = (await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../execution-artifacts.mjs'
  )) as { extractFinalAgentMessage: (stdout: string) => string };
  const stdout = [
    JSON.stringify({ type: 'item.completed', item: { type: 'tool_result', text: 'not a reply' } }),
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'agent_message', text: 'first reply' },
    }),
    JSON.stringify({ type: 'item.completed', item: { type: 'tool_result', text: 'large output' } }),
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'agent_message', text: 'final reply\nwith state' },
    }),
    JSON.stringify({ type: 'turn.completed' }),
  ].join('\n');
  assert.equal(extractFinalAgentMessage(stdout), 'final reply\nwith state');
  assert.equal(extractFinalAgentMessage('not json\n'), '');
});

test('a complete sanitized final response is independent judge evidence', async () => {
  const { reviewScenarioAssertions } = await loadSemanticModule();
  let captured:
    | {
        criteria: Array<{ evidenceRefs: string[] }>;
        evidence: Array<{ ref: string; content: string }>;
      }
    | undefined;
  const finalResponse =
    'Final response: the proposal remains proposed; no durable write was claimed.';
  const artifacts = {
    observationArtifact: {
      semanticReviewRequests: [
        { assertionId: 'pass-1', criterion: 'The final response matches durable state.' },
      ],
    },
    evidenceComplete: true,
    transcript: `${'large earlier tool output\n'.repeat(20_000)}${finalResponse}`,
    diffArtifact: '# no durable changes\n',
    finalResponse,
  };
  const evaluation = { passValues: [null], forbiddenValues: [], details: [] as string[] };
  await withJudgeEnv(null, null, () =>
    reviewScenarioAssertions(
      {
        model: 'gpt-5.6-sol',
        scenarioId: 'semantic-final-response',
        repo: '/fixture/repo',
        recordDir: '/fixture/record',
        runJudge: async (input) => {
          captured = input;
          return { outcome: 'passed', decisions: [], transport: 'completed', errors: [] };
        },
      },
      { everyTurnCompleted: true },
      artifacts,
      evaluation,
      '{}\n',
    ),
  );
  assert.ok(captured);
  assert.ok(captured.criteria[0]?.evidenceRefs.includes('final-response'));
  assert.deepEqual(
    captured.evidence.find((item) => item.ref === 'final-response'),
    { ref: 'final-response', content: finalResponse },
  );
});
