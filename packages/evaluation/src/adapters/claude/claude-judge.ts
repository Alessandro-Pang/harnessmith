/**
 * Claude-bound semantic judge transport. The shared strict orchestration
 * (prompt, bounded evidence, output validation, fixed parameters, artifact
 * persistence) stays host-neutral in `judges/judge-run`; this binding only
 * supplies the isolated config environment, the official non-interactive
 * `claude -p` invocation in read-only plan mode, and the bounded process runner.
 * Dangerous permission bypass is never used. The judge capture is normalized
 * into the shared agent-message JSONL shape so the shared `parseAgentJson` reads
 * the final result text, with forwarded-secret redaction applied before any
 * persistence. Like every host judge, it stays advisory-only unless the shared
 * calibration gate proves release-blocking evidence.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type JudgeHostBinding,
  runSemanticReview as runSharedSemanticReview,
  type SemanticReviewRunOptions,
} from '../../judges/judge-run.js';
import type {
  SemanticReviewCriterion,
  SemanticReviewEvidence,
  SemanticReviewResult,
} from '../../judges/semantic-review.js';
import type { HostProcessInvocation, RunHostProcess } from '../../runner/host-process.js';
import { runBoundedHostProcess } from '../../runner/host-process.js';
import { semanticJudgeModelParameters } from '../../scoring/model/judge-binding.js';
import { forwardedClaudeSecrets, redactClaudeForwardedSecrets } from './claude-artifacts.js';
import { createClaudeEnvironment } from './claude-environment.js';

const defaultJudgeModel = 'claude-sonnet-4-6';

/** Disposable isolated judge config; explicit API-key passthrough or symlinked credentials. */
function createIsolatedClaudeJudgeEnvironment(): {
  env: NodeJS.ProcessEnv;
  cleanup: () => void;
} {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-claude-judge-'));
  chmodSync(root, 0o700);
  const home = join(root, 'home');
  const configDir = join(root, 'claude-config');
  const temp = join(root, 'tmp');
  for (const path of [home, configDir, temp]) mkdirSync(path, { recursive: true, mode: 0o700 });
  const env: NodeJS.ProcessEnv = { HOME: home, CLAUDE_CONFIG_DIR: configDir, TMPDIR: temp };
  const ambientKey = process.env.ANTHROPIC_API_KEY;
  if (typeof ambientKey === 'string' && ambientKey.trim()) {
    env.ANTHROPIC_API_KEY = ambientKey;
  } else {
    const sourceConfig = process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME ?? '', '.claude');
    const credentials = join(sourceConfig, '.credentials.json');
    if (existsSync(credentials)) symlinkSync(credentials, join(configDir, '.credentials.json'));
  }
  return {
    env,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** Read-only Claude CLI invocation with the fixed, evidence-recorded judge parameters. */
function buildClaudeJudgeInvocation(options: {
  workspace: string;
  model: string;
}): HostProcessInvocation {
  return {
    executable: 'claude',
    args: [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--model',
      options.model,
      '--permission-mode',
      'plan',
      '--strict-mcp-config',
      '--mcp-config',
      '{"mcpServers":{}}',
      '--disallowedTools',
      'WebFetch WebSearch',
      '--effort',
      String(semanticJudgeModelParameters.reasoningEffort),
    ],
    cwd: options.workspace,
  };
}

/**
 * Normalize one Claude stream-json judge capture into the shared agent-message
 * JSONL shape `parseAgentJson` consumes: the last `result` event's final text is
 * the judge's answer. A missing/empty result exposes no message (validation then
 * fails closed to inconclusive).
 */
function normalizeClaudeJudgeStdout(stdout: string): string {
  let finalText = '';
  for (const line of String(stdout).split(/\r?\n/u)) {
    if (!line.trim()) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (!event || typeof event !== 'object') continue;
    const record = event as { type?: unknown; result?: unknown };
    if (record.type === 'result' && typeof record.result === 'string') finalText = record.result;
  }
  if (!finalText.trim()) return '';
  return `${JSON.stringify({
    type: 'item.completed',
    item: { type: 'agent_message', text: finalText },
  })}\n`;
}

/** Bounded real-process judge transport with the Claude environment allowlist injected. */
const runClaudeJudgeProcess: RunHostProcess = (options) =>
  runBoundedHostProcess({ ...options, createEnvironment: createClaudeEnvironment });

/**
 * Judge host binding; an injected transport (deterministic agent stand-in) is
 * wrapped with the same normalization/redaction as the real bounded transport.
 */
function createClaudeJudgeHostBinding(
  options: { model?: string; runProcess?: RunHostProcess } = {},
): JudgeHostBinding {
  const model = options.model ?? defaultJudgeModel;
  const transport = options.runProcess ?? runClaudeJudgeProcess;
  return {
    defaultModel: model,
    createEnvironment: createIsolatedClaudeJudgeEnvironment,
    buildInvocation: buildClaudeJudgeInvocation,
    runProcess: async (processOptions) => {
      const capture = await transport(processOptions);
      if (capture.kind !== 'completed') return capture;
      const secrets = [
        ...forwardedClaudeSecrets(processOptions.invocation.env ?? {}),
        ...forwardedClaudeSecrets(process.env),
      ];
      return {
        ...capture,
        stdout: redactClaudeForwardedSecrets(normalizeClaudeJudgeStdout(capture.stdout), secrets),
      };
    },
  };
}

/** Claude-bound semantic review; the strict shared orchestration stays host-neutral. */
export function runClaudeSemanticReview(
  options: Omit<SemanticReviewRunOptions, 'host'> & {
    criteria: SemanticReviewCriterion[];
    evidence: SemanticReviewEvidence[];
    runProcess?: RunHostProcess;
  },
): Promise<SemanticReviewResult> {
  const { runProcess, ...shared } = options;
  return runSharedSemanticReview({
    ...shared,
    host: createClaudeJudgeHostBinding({
      ...(options.model !== undefined ? { model: options.model } : {}),
      ...(runProcess ? { runProcess } : {}),
    }),
  });
}
