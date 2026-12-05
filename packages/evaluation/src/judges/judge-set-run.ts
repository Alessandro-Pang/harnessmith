import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import {
  type CalibrationCategory,
  type CalibrationSet,
  type JudgeRubric,
  verifyRubricBinding,
} from '../scoring/model/calibration.js';
import {
  computeJudgeBinding,
  type JudgeBinding,
  type JudgeModelParameters,
} from '../scoring/model/judge-binding.js';
import type { JudgeOutcome } from '../scoring/model/semantic-judge.js';
import type {
  SemanticReviewCriterion,
  SemanticReviewEvidence,
  SemanticReviewResult,
} from './semantic-review.js';

/**
 * Injectable per-case reviewer. Production wires the OpenCode-bound
 * `runSemanticReview`; unit tests inject a deterministic reviewer so no real
 * model or host process is ever started. The reviewer receives only the
 * criterion and bounded evidence — never a human label or annotation.
 */
export type JudgeSetCaseRunner = (input: {
  criteria: SemanticReviewCriterion[];
  evidence: SemanticReviewEvidence[];
  workspace: string;
  model: string;
  signal?: AbortSignal;
}) => Promise<SemanticReviewResult>;

/** Bounded fingerprint of one supplied evidence item; never the raw transcript. */
type JudgeRunEvidenceSummary = {
  ref: string;
  bytes: number;
  sha256: string;
  preview: string;
};

/**
 * One judged case: the reviewer's raw bounded result plus an evidence summary.
 * Deliberately excludes `humanLabel` and `annotation` — this command produces
 * judge verdicts, not human labels, and must never copy a label into a verdict.
 */
type JudgeRunCaseRecord = {
  id: string;
  category: CalibrationCategory;
  verdict: JudgeOutcome;
  result: SemanticReviewResult;
  evidence: JudgeRunEvidenceSummary[];
};

/**
 * Verdict evidence for a whole set. The `binding` + `verdicts` fields are the
 * exact contract consumed by `eval:judge:meta` and the release verifier; the
 * identity fields and `cases` records are bounded provenance. `synthetic` is
 * copied verbatim from the input set and is never promoted to a real claim.
 */
export type JudgeRunArtifact = {
  schemaVersion: 1;
  recordType: 'judge-run-verdicts';
  setId: string;
  judgeId: string;
  rubricId: string;
  split: CalibrationSet['split'];
  synthetic: boolean;
  binding: JudgeBinding;
  verdicts: Record<string, JudgeOutcome>;
  cases: JudgeRunCaseRecord[];
};

export type JudgeSetRunOptions = {
  set: CalibrationSet;
  rubric: JudgeRubric;
  model: string;
  workspace: string;
  runner: JudgeSetCaseRunner;
  /** Actual Host-applied parameters; unknown effort stays explicit and cannot become release proof. */
  parameters?: JudgeModelParameters;
  signal?: AbortSignal;
};

const MAX_MODEL_LENGTH = 128;
const MAX_EVIDENCE_PREVIEW_BYTES = 256;

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function evidencePreview(content: string): string {
  if (Buffer.byteLength(content, 'utf8') <= MAX_EVIDENCE_PREVIEW_BYTES) return content;
  return `${content.slice(0, MAX_EVIDENCE_PREVIEW_BYTES)}\n[truncated]`;
}

function evidenceSummary(evidence: SemanticReviewEvidence[]): JudgeRunEvidenceSummary[] {
  return evidence.map((item) => ({
    ref: item.ref,
    bytes: Buffer.byteLength(item.content, 'utf8'),
    sha256: sha256(item.content),
    preview: evidencePreview(item.content),
  }));
}

/**
 * Run the semantic judge over every case of a calibration/held-out set and
 * produce fail-closed verdict evidence. Identity (rubric binding, explicit
 * model, disposable workspace) is validated before any reviewer runs; each
 * verdict is the reviewer's own outcome, never derived from `humanLabel`.
 */
export async function runJudgeSet(options: JudgeSetRunOptions): Promise<JudgeRunArtifact> {
  const { set, rubric, model, workspace, runner, signal } = options;
  const bindingErrors = verifyRubricBinding(set, rubric);
  if (bindingErrors.length > 0) throw new Error(bindingErrors.join('; '));
  if (typeof model !== 'string' || model.length === 0 || model.length > MAX_MODEL_LENGTH) {
    throw new Error(
      `judge run model must be a non-empty string of at most ${MAX_MODEL_LENGTH} characters`,
    );
  }
  if (!isAbsolute(workspace) || !existsSync(workspace)) {
    throw new Error('judge run workspace must be an existing absolute path');
  }
  if (set.cases.length === 0) throw new Error('judge run requires at least one case');

  // OpenCode currently exposes no reasoning-effort flag in the judge invocation. Record that fact
  // instead of claiming the shared medium policy was actually applied by the Host.
  const parameters = options.parameters ?? { reasoningEffort: 'unknown' };
  const binding = computeJudgeBinding({ set, rubric, model, parameters });

  const verdicts: Record<string, JudgeOutcome> = {};
  const cases: JudgeRunCaseRecord[] = [];
  for (const item of set.cases) {
    // Only the criterion and bounded evidence reach the reviewer. humanLabel
    // and annotation are intentionally never read here.
    const result = await runner({
      criteria: [item.criterion],
      evidence: item.evidence,
      workspace,
      model,
      ...(signal ? { signal } : {}),
    });
    const verdict: JudgeOutcome = result.outcome;
    verdicts[item.id] = verdict;
    cases.push({
      id: item.id,
      category: item.category,
      verdict,
      result: { ...result, parameters },
      evidence: evidenceSummary(item.evidence),
    });
  }

  return {
    schemaVersion: 1,
    recordType: 'judge-run-verdicts',
    setId: set.setId,
    judgeId: set.judgeId,
    rubricId: rubric.rubricId,
    split: set.split,
    synthetic: set.synthetic,
    binding,
    verdicts,
    cases,
  };
}
