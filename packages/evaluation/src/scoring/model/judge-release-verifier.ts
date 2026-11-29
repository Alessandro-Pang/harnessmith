import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import type { AnySchema } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import {
  type CalibrationSet,
  defaultHeldOutSetPath,
  defaultRubricPath,
  type JudgeRubric,
  readCalibrationSet,
  readRubric,
  verifyRubricBinding,
} from './calibration.js';
import {
  computeJudgeBinding,
  type JudgeBinding,
  type JudgeModelParameters,
  judgeBindingDrift,
  judgeParametersEqual,
  parseJudgeBinding,
} from './judge-binding.js';
import {
  defaultMetaEvalPolicy,
  type JudgeMetaReport,
  runJudgeMetaEvaluation,
} from './meta-eval.js';
import type { JudgeOutcome } from './semantic-judge.js';

export type JudgeReleaseVerification = {
  status: 'release-blocking' | 'advisory';
  reasons: string[];
  report: JudgeMetaReport | null;
};

const metaReportSchemaPath = fileURLToPath(
  new URL('../../../judges/schemas/judge-meta-report.schema.json', import.meta.url),
);

function loadReport(options: { report?: unknown; reportPath?: string }): {
  report: JudgeMetaReport | null;
  reasons: string[];
} {
  let raw: unknown = options.report;
  if (raw === undefined) {
    if (!options.reportPath) return { report: null, reasons: ['judge-meta-report-missing'] };
    try {
      raw = JSON.parse(readFileSync(options.reportPath, 'utf8'));
    } catch (error) {
      return { report: null, reasons: [`judge-meta-report-unreadable: ${String(error)}`] };
    }
  }
  const schema = JSON.parse(readFileSync(metaReportSchemaPath, 'utf8')) as AnySchema;
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  if (validate(raw)) return { report: raw as JudgeMetaReport, reasons: [] };
  return {
    report: null,
    reasons: (validate.errors ?? []).map(
      (error) =>
        `judge-meta-report-invalid: ${error.instancePath || '/'} ${error.message ?? 'invalid'}`,
    ),
  };
}

function loadCalibrationContext(
  setPath?: string,
  rubricPath?: string,
): { set: CalibrationSet | null; rubric: JudgeRubric | null; reasons: string[] } {
  const reasons: string[] = [];
  let set: CalibrationSet | null = null;
  let rubric: JudgeRubric | null = null;
  try {
    set = readCalibrationSet(setPath ?? defaultHeldOutSetPath);
  } catch (error) {
    reasons.push(`judge-calibration-set-invalid: ${String(error)}`);
  }
  try {
    rubric = readRubric(rubricPath ?? defaultRubricPath);
  } catch (error) {
    reasons.push(`judge-rubric-invalid: ${String(error)}`);
  }
  return { set, rubric, reasons };
}

function bindingReasons(
  report: JudgeMetaReport,
  set: CalibrationSet,
  rubric: JudgeRubric,
): string[] {
  const reasons: string[] = [];
  if (verifyRubricBinding(set, rubric).length > 0) reasons.push('rubric-binding-mismatch');
  if (report.judgeId !== set.judgeId) reasons.push('judge-id-mismatch');
  if (report.setId !== set.setId) reasons.push('calibration-set-id-mismatch');
  if (report.rubricId !== rubric.rubricId) reasons.push('rubric-id-mismatch');
  if (report.split !== set.split) reasons.push('calibration-split-mismatch');
  if (report.binding) {
    const expected = computeJudgeBinding({
      set,
      rubric,
      model: report.binding.model,
      parameters: report.binding.parameters,
    });
    reasons.push(...judgeBindingDrift(expected, report.binding));
    if (!report.verdictBinding) reasons.push('missing-report-verdict-binding');
    else {
      reasons.push(
        ...bindingIdentityReasons(report.binding, report.verdictBinding, 'report-verdict-binding'),
      );
    }
  }
  return reasons;
}

function bindingIdentityReasons(
  expected: JudgeBinding,
  actual: JudgeBinding,
  prefix: string,
): string[] {
  const reasons = judgeBindingDrift(expected, actual).map((reason) => `${prefix}:${reason}`);
  if (expected.model !== actual.model) reasons.push(`${prefix}:model-mismatch`);
  if (!judgeParametersEqual(expected.parameters, actual.parameters)) {
    reasons.push(`${prefix}:parameters-mismatch`);
  }
  return reasons;
}

function rescoreReasons(
  report: JudgeMetaReport,
  set: CalibrationSet,
  rubric: JudgeRubric,
  verdicts: Readonly<Record<string, JudgeOutcome>>,
  verdictBinding: JudgeBinding,
): string[] {
  const rescored = runJudgeMetaEvaluation(set, verdicts, defaultMetaEvalPolicy, {
    rubric,
    verdictBinding,
  });
  if (rescored.gate.result !== 'passed' || rescored.advisoryOnly)
    return ['judge-meta-rescore-failed'];
  if (
    !isDeepStrictEqual(rescored.metrics, report.metrics) ||
    !isDeepStrictEqual(rescored.totals, report.totals)
  )
    return ['judge-meta-rescore-mismatch'];
  return [];
}

/**
 * Standalone, fail-closed verifier for judge release evidence (design §8.3/§9.4).
 * A judge may support release-blocking decisions only when its meta report is
 * schema-valid, passing, non-advisory, based on real (non-synthetic) held-out
 * labels, bound to the current judge implementation/model/prompt/rubric/evidence
 * schema/calibration set, and reproducible from the supplied verdict evidence.
 * Anything else is advisory.
 *
 * Runtime callers and `contracts/eval-suite-judge.ts` pass the actual verdict
 * binding separately from the report, plus the fixed execution parameters.
 * The suite gate reads the frozen artifacts persisted by the suite executor.
 */
export function verifyJudgeReleaseEvidence(options: {
  report?: unknown;
  reportPath?: string;
  setPath?: string;
  rubricPath?: string;
  expectedModel?: string;
  expectedParameters?: JudgeModelParameters;
  verdicts?: Readonly<Record<string, JudgeOutcome>> | null;
  /** Independently supplied binding from the verdict evidence, never report.binding. */
  verdictBinding?: unknown;
}): JudgeReleaseVerification {
  const { report, reasons: loadReasons } = loadReport(options);
  if (!report) return { status: 'advisory', reasons: loadReasons, report: null };
  const reasons: string[] = [];
  if (report.gate.result !== 'passed' || report.advisoryOnly)
    reasons.push('judge-meta-gate-not-passed');
  if (report.synthetic) reasons.push('synthetic-calibration-set');
  if (!report.binding) reasons.push('missing-judge-binding');
  const context = loadCalibrationContext(options.setPath, options.rubricPath);
  reasons.push(...context.reasons);
  if (context.set && context.rubric)
    reasons.push(...bindingReasons(report, context.set, context.rubric));
  if (options.expectedModel !== undefined && report.binding?.model !== options.expectedModel)
    reasons.push('judge-model-mismatch');
  if (
    options.expectedParameters !== undefined &&
    (!report.binding ||
      !judgeParametersEqual(report.binding.parameters, options.expectedParameters))
  )
    reasons.push('judge-parameters-mismatch');
  let actualVerdictBinding: JudgeBinding | null = null;
  if (options.verdictBinding === undefined || options.verdictBinding === null) {
    reasons.push('missing-verdict-binding');
  } else {
    try {
      actualVerdictBinding = parseJudgeBinding(options.verdictBinding);
      if (report.binding) {
        reasons.push(
          ...bindingIdentityReasons(report.binding, actualVerdictBinding, 'verdict-binding'),
        );
      }
    } catch (error) {
      reasons.push(`invalid-verdict-binding: ${String(error)}`);
    }
  }
  if (!options.verdicts) reasons.push('missing-verdict-evidence');
  else if (context.set && context.rubric && actualVerdictBinding) {
    reasons.push(
      ...rescoreReasons(
        report,
        context.set,
        context.rubric,
        options.verdicts,
        actualVerdictBinding,
      ),
    );
  }
  return reasons.length
    ? { status: 'advisory', reasons, report }
    : { status: 'release-blocking', reasons, report };
}
