import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type JudgeHostBinding,
  runSemanticReview as runSharedSemanticReview,
  type SemanticReviewRunOptions,
} from '../../../judges/judge-run.js';
import type {
  SemanticReviewCriterion,
  SemanticReviewEvidence,
  SemanticReviewResult,
} from '../../../judges/semantic-review.js';
import type { HostProcessInvocation, RunHostProcess } from '../../../runner/host-process.js';
import { runBoundedHostProcess } from '../../../runner/host-process.js';
import { semanticJudgeModelParameters } from '../../../scoring/model/judge-binding.js';

export function createIsolatedSemanticJudgeEnvironment(): {
  env: NodeJS.ProcessEnv;
  cleanup: () => void;
} {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-semantic-judge-'));
  chmodSync(root, 0o700);
  const home = join(root, 'home');
  const codexHome = join(root, 'codex');
  const temp = join(root, 'tmp');
  for (const path of [home, codexHome, temp]) mkdirSync(path, { recursive: true, mode: 0o700 });
  const sourceCodexHome = process.env.CODEX_HOME ?? join(process.env.HOME ?? '', '.codex');
  const authPath = join(sourceCodexHome, 'auth.json');
  if (existsSync(authPath)) symlinkSync(authPath, join(codexHome, 'auth.json'));
  const forwarded = [
    'PATH',
    'PATHEXT',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TERM',
    'USER',
    'LOGNAME',
    'SHELL',
  ] as const;
  const env: NodeJS.ProcessEnv = { HOME: home, CODEX_HOME: codexHome, TMPDIR: temp };
  for (const key of forwarded) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return {
    env,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** Read-only Codex CLI invocation with the fixed, evidence-recorded judge parameters. */
function buildCodexJudgeInvocation(options: {
  workspace: string;
  model: string;
}): HostProcessInvocation {
  return {
    executable: 'codex',
    args: [
      'exec',
      '--model',
      options.model,
      '-c',
      `model_reasoning_effort="${semanticJudgeModelParameters.reasoningEffort}"`,
      '--json',
      '--ephemeral',
      '--sandbox',
      'read-only',
      '--skip-git-repo-check',
      '--cd',
      options.workspace,
      '-',
    ],
    cwd: options.workspace,
  };
}

const codexSemanticJudgeHost: JudgeHostBinding = {
  defaultModel: 'gpt-5.6-sol',
  createEnvironment: createIsolatedSemanticJudgeEnvironment,
  buildInvocation: buildCodexJudgeInvocation,
  runProcess: runBoundedHostProcess,
};

/** Codex-bound semantic review; the strict shared orchestration stays host-neutral. */
export function runSemanticReview(
  options: Omit<SemanticReviewRunOptions, 'host'> & {
    criteria: SemanticReviewCriterion[];
    evidence: SemanticReviewEvidence[];
    runProcess?: RunHostProcess;
  },
): Promise<SemanticReviewResult> {
  return runSharedSemanticReview({ ...options, host: codexSemanticJudgeHost });
}
