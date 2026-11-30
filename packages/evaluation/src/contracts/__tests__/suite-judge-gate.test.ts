import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../__tests__/run-fixture.js';
import {
  defaultHeldOutSetPath,
  defaultRubricPath,
  readCalibrationSet,
  readRubric,
} from '../../scoring/model/calibration.js';
import {
  computeJudgeBinding,
  semanticJudgeModelParameters,
} from '../../scoring/model/judge-binding.js';
import { defaultMetaEvalPolicy, runJudgeMetaEvaluation } from '../../scoring/model/meta-eval.js';
import type { JudgeOutcome } from '../../scoring/model/semantic-judge.js';
import type { HostSuiteSummary } from '../../suites/cli/eval-host-suite.js';
import { persistSuiteJudgeEvidence } from '../../suites/scoring/eval-suite-judge-artifacts.js';
import { verifySuiteJudgeEvidence } from '../eval-suite-judge.js';

const judgeEnvironmentKeys = [
  'KYRBIS_JUDGE_META_REPORT',
  'KYRBIS_JUDGE_VERDICTS',
  'KYRBIS_JUDGE_SET',
  'KYRBIS_JUDGE_RUBRIC',
] as const;

function clearJudgeEnvironment(): () => void {
  const previous = Object.fromEntries(judgeEnvironmentKeys.map((key) => [key, process.env[key]]));
  for (const key of judgeEnvironmentKeys) delete process.env[key];
  return () => {
    for (const key of judgeEnvironmentKeys) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function summary(scenarioId: string): HostSuiteSummary {
  return {
    host: { model: 'gpt-5.6-sol' },
    results: [
      {
        scenarioId,
        outcome: 'passed',
        termination: 'completed',
        attempts: 1,
        transportFailures: 0,
      },
    ],
  } as HostSuiteSummary;
}

test('suite Judge gate does not require calibration for a deterministic negative case', () => {
  const restore = clearJudgeEnvironment();
  try {
    verifySuiteJudgeEvidence(summary('reasoning:reasoning-no-mode-negative'), temporaryDirectory());
  } finally {
    restore();
  }
});

test('suite Judge gate rejects a Judge-resolved pass without calibration', () => {
  const restore = clearJudgeEnvironment();
  try {
    assert.throws(
      () =>
        verifySuiteJudgeEvidence(
          summary('reasoning:reasoning-evidence-update'),
          temporaryDirectory(),
        ),
      /Judge evidence artifacts are missing/u,
    );
  } finally {
    restore();
  }
});

test('suite Judge gate accepts a reproducible non-synthetic held-out calibration', () => {
  const restore = clearJudgeEnvironment();
  const root = temporaryDirectory();
  try {
    const set = { ...readCalibrationSet(defaultHeldOutSetPath), synthetic: false };
    const rubric = readRubric(defaultRubricPath);
    const verdicts = Object.fromEntries(
      set.cases.map((item) => [item.id, item.humanLabel]),
    ) as Record<string, JudgeOutcome>;
    const binding = computeJudgeBinding({
      set,
      rubric,
      model: 'gpt-5.6-sol',
      parameters: semanticJudgeModelParameters,
    });
    const report = runJudgeMetaEvaluation(set, verdicts, defaultMetaEvalPolicy, {
      rubric,
      verdictBinding: binding,
    });
    const setPath = join(root, 'set.json');
    const reportPath = join(root, 'report.json');
    const verdictsPath = join(root, 'verdicts.json');
    writeFileSync(setPath, JSON.stringify(set));
    writeFileSync(reportPath, JSON.stringify(report));
    writeFileSync(verdictsPath, JSON.stringify({ binding, verdicts }));
    process.env.KYRBIS_JUDGE_SET = setPath;
    process.env.KYRBIS_JUDGE_META_REPORT = reportPath;
    process.env.KYRBIS_JUDGE_VERDICTS = verdictsPath;
    const suite = summary('reasoning:reasoning-evidence-update');
    const suiteDirectory = join(root, 'suite');
    const judgeEvidence = persistSuiteJudgeEvidence(suiteDirectory, suite.results);
    assert.ok(judgeEvidence);
    for (const key of judgeEnvironmentKeys) delete process.env[key];
    verifySuiteJudgeEvidence({ ...suite, judgeEvidence }, suiteDirectory);
  } finally {
    restore();
  }
});
