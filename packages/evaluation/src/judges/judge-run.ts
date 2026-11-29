import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type {
  HostProcessCapture,
  HostProcessInvocation,
  RunHostProcess,
} from '../runner/host-process.js';
import { semanticJudgeModelParameters } from '../scoring/model/judge-binding.js';
import {
  buildSemanticJudgePrompt,
  parseAgentJson,
  type SemanticReviewCriterion,
  type SemanticReviewEvidence,
  type SemanticReviewResult,
  validateSemanticJudgeOutput,
} from './semantic-review.js';

/**
 * Host-specific judge transport binding. The shared orchestration owns the
 * prompt, bounded evidence, strict output validation, fixed model parameters,
 * and artifact persistence; a concrete adapter supplies the isolated CLI
 * environment, the invocation, and the bounded process runner.
 */
export type JudgeHostBinding = {
  defaultModel: string;
  createEnvironment: () => { env: NodeJS.ProcessEnv; cleanup: () => void };
  buildInvocation: (input: { workspace: string; model: string }) => HostProcessInvocation;
  runProcess: RunHostProcess;
};

export type SemanticReviewRunOptions = {
  criteria: SemanticReviewCriterion[];
  evidence: SemanticReviewEvidence[];
  workspace: string;
  model?: string;
  signal?: AbortSignal;
  outputFile?: string;
  host: JudgeHostBinding;
  runProcess?: RunHostProcess;
};

export async function runSemanticReview(
  options: SemanticReviewRunOptions,
): Promise<SemanticReviewResult> {
  const errors: string[] = [];
  if (!isAbsolute(options.workspace) || !existsSync(options.workspace)) {
    return {
      outcome: 'inconclusive',
      decisions: [],
      transport: 'inconclusive',
      errors: ['semantic judge workspace is missing or not absolute'],
    };
  }
  const prompt = buildSemanticJudgePrompt(options.criteria, options.evidence);
  const isolated = options.host.createEnvironment();
  try {
    const runProcess = options.runProcess ?? options.host.runProcess;
    const capture = await runProcess({
      invocation: {
        ...options.host.buildInvocation({
          workspace: options.workspace,
          model: options.model ?? options.host.defaultModel,
        }),
        env: isolated.env,
      },
      prompt,
      signal: options.signal ?? AbortSignal.timeout(900_000),
      maxOutputBytes: 1024 * 1024,
    });
    return finishSemanticReview(options, capture, errors);
  } finally {
    isolated.cleanup();
  }
}

function finishSemanticReview(
  options: {
    criteria: SemanticReviewCriterion[];
    evidence: SemanticReviewEvidence[];
    outputFile?: string;
  },
  capture: HostProcessCapture,
  errors: string[],
): SemanticReviewResult {
  if (capture.kind !== 'completed') {
    return {
      outcome: 'inconclusive',
      decisions: [],
      transport: 'inconclusive',
      errors: [`semantic judge transport: ${capture.kind}/${capture.reason}`],
    };
  }
  const validated = validateSemanticJudgeOutput(
    parseAgentJson(capture.stdout),
    options.criteria,
    options.evidence,
  );
  if (validated.errors.length) errors.push(...validated.errors);
  const outcome: SemanticReviewResult['outcome'] = errors.length
    ? 'inconclusive'
    : validated.decisions.some((item) => item.status === 'failed')
      ? 'failed'
      : validated.decisions.every((item) => item.status === 'passed')
        ? 'passed'
        : 'inconclusive';
  const result = {
    outcome,
    decisions: validated.decisions,
    transport: 'completed' as const,
    parameters: { ...semanticJudgeModelParameters },
    errors,
  };
  if (options.outputFile) {
    mkdirSync(join(options.outputFile, '..'), { recursive: true });
    writeFileSync(options.outputFile, `${JSON.stringify(result, null, 2)}\n`);
  }
  return result;
}
