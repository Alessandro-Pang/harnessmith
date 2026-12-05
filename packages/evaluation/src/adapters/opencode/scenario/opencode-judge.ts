/**
 * OpenCode-bound semantic judge transport. The shared strict orchestration
 * (prompt, bounded evidence, output validation, fixed parameters, artifact
 * persistence) stays host-neutral in `judges/judge-run`; this binding only
 * supplies the isolated XDG environment, the official non-interactive
 * invocation, and the bounded OpenCode process runner. `--auto` is never used.
 * The judge capture is normalized into the shared HostEvent shape so the shared
 * `parseAgentJson` reads the final agent message, with provider-secret redaction
 * applied before any persistence.
 *
 * OpenCode exposes no read-only sandbox flag; the judge runs in a disposable
 * XDG-isolated workspace and stays advisory-only unless the shared calibration
 * gate proves release-blocking evidence.
 */
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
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
import { forwardedProviderSecrets, redactForwardedSecrets } from '../opencode-artifacts.mjs';
import { prepareOpenCodeFixtureEnv } from '../opencode-environment.js';
import { buildOpenCodeTurnArgs, runBoundedOpenCodeProcess } from '../opencode-transport.js';
import { normalizeOpenCodeStdout } from './opencode-events.mjs';

const defaultJudgeModel = 'anthropic/claude-sonnet-4-6';

function createIsolatedOpenCodeJudgeEnvironment(model: string): {
  env: NodeJS.ProcessEnv;
  cleanup: () => void;
} {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-opencode-judge-'));
  chmodSync(root, 0o700);
  const home = join(root, 'home');
  const fixtureEnv = prepareOpenCodeFixtureEnv({ root, repo: join(root, 'workspace'), model });
  return {
    env: { HOME: home, ...fixtureEnv },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** The shared judge prompt arrives on stdin; OpenCode requires it as the final positional. */
export const runOpenCodeJudgeProcess: RunHostProcess = (options) => {
  if (typeof options.prompt !== 'string' || options.prompt.length === 0) {
    throw new Error('OpenCode semantic judge requires the exact shared judge prompt');
  }
  return runBoundedOpenCodeProcess({
    ...options,
    invocation: {
      ...options.invocation,
      args: [...options.invocation.args, options.prompt],
    },
  });
};

function buildOpenCodeJudgeInvocation(options: {
  workspace: string;
  model: string;
}): HostProcessInvocation {
  return {
    executable: 'opencode',
    args: buildOpenCodeTurnArgs({ model: options.model }),
    cwd: options.workspace,
  };
}

/**
 * Judge host binding; an injected transport (deterministic agent stand-in) is
 * wrapped with the same normalization/redaction as the real bounded transport.
 */
function createOpenCodeJudgeHostBinding(
  options: { model?: string; runProcess?: RunHostProcess } = {},
): JudgeHostBinding {
  const model = options.model ?? defaultJudgeModel;
  const transport = options.runProcess ?? runOpenCodeJudgeProcess;
  return {
    defaultModel: model,
    createEnvironment: () => createIsolatedOpenCodeJudgeEnvironment(model),
    buildInvocation: buildOpenCodeJudgeInvocation,
    runProcess: async (processOptions) => {
      const capture = await transport(processOptions);
      if (capture.kind !== 'completed') return capture;
      const secrets = forwardedProviderSecrets(processOptions.invocation.env ?? {}, process.env);
      return {
        ...capture,
        stdout: redactForwardedSecrets(normalizeOpenCodeStdout(capture.stdout).stdout, secrets),
      };
    },
  };
}

/** OpenCode-bound semantic review; the strict shared orchestration stays host-neutral. */
export function runSemanticReview(
  options: Omit<SemanticReviewRunOptions, 'host'> & {
    criteria: SemanticReviewCriterion[];
    evidence: SemanticReviewEvidence[];
    runProcess?: RunHostProcess;
  },
): Promise<SemanticReviewResult> {
  const { runProcess, ...shared } = options;
  return runSharedSemanticReview({
    ...shared,
    host: createOpenCodeJudgeHostBinding({
      ...(options.model !== undefined ? { model: options.model } : {}),
      ...(runProcess ? { runProcess } : {}),
    }),
  });
}
