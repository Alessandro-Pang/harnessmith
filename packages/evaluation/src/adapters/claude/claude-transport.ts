import { isAbsolute } from 'node:path';
import { execa } from 'execa';
import { whichCommand } from 'which-command';
import { createClaudeEnvironment } from './claude-environment.js';

const maximumHostOutputBytes = 1024 * 1024;

/** Probe-detected optional flags; absent flags are never invented (Claude Code 2.1.74 probe). */
export interface ClaudeCapabilityFlags {
  /** `--permission-prompts none` exists only on builds whose help advertises it. */
  permissionPrompts: boolean;
  /** `--effort <level>` exists on Claude Code 2.1.74+. */
  effort: boolean;
}

export const DEFAULT_CLAUDE_CAPABILITIES: ClaudeCapabilityFlags = {
  permissionPrompts: false,
  effort: true,
};

export type ClaudeProcessInvocation = {
  executable: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
};

export type ClaudeProcessCapture =
  | { kind: 'completed'; exitCode: 0; stdout: string; stderr: string }
  | {
      kind: 'transport-failure';
      reason: 'canceled' | 'connection' | 'process-unavailable' | 'auth';
    }
  | { kind: 'evaluator-failure'; reason: 'output-limit' }
  | {
      kind: 'evaluator-failure';
      reason: 'host-exit';
      exitCode: number | null;
      stdout: string;
      stderr: string;
    };

export type RunClaudeProcess = (options: {
  invocation: ClaudeProcessInvocation;
  prompt: string;
  signal: AbortSignal;
  maxOutputBytes: number;
}) => Promise<ClaudeProcessCapture>;

/** Dangerous permission bypass is forbidden for every evaluation invocation. */
const forbiddenArgumentPatterns = [
  /--dangerously-skip-permissions/u,
  /--allow-dangerously-skip-permissions/u,
  /^bypassPermissions$/u,
];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * Official non-interactive contract: `claude -p` with stream-json output, an
 * explicit session id or resume, bounded permission mode `acceptEdits` plus a
 * minimal Bash allowlist for the candidate Harness CLI. Never a dangerous bypass.
 */
export function buildClaudeInvocation(options: {
  executable?: string;
  model: string;
  workspace: string;
  sessionId?: string;
  resumeSessionId?: string;
  addDirs?: readonly string[];
  capabilities?: ClaudeCapabilityFlags;
}): ClaudeProcessInvocation {
  if (!isAbsolute(options.workspace)) {
    throw new Error('Claude Host Eval requires an absolute workspace path');
  }
  if (!options.model.trim()) throw new Error('Claude Host Eval requires an explicit model');
  if (options.sessionId && options.resumeSessionId) {
    throw new Error('Claude session id and resume are mutually exclusive');
  }
  for (const id of [options.sessionId, options.resumeSessionId]) {
    if (id !== undefined && !UUID_PATTERN.test(id)) {
      throw new Error('Claude session ids must be valid UUIDs');
    }
  }
  const capabilities = options.capabilities ?? DEFAULT_CLAUDE_CAPABILITIES;
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    options.model,
    '--permission-mode',
    'acceptEdits',
    '--allowedTools',
    'Bash(node:*) Bash(krx:*) Bash(kyrbis:*)',
    '--disallowedTools',
    'WebFetch WebSearch',
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    ...(options.addDirs ?? []).flatMap((directory) => ['--add-dir', directory]),
    ...(options.sessionId ? ['--session-id', options.sessionId] : []),
    ...(options.resumeSessionId ? ['--resume', options.resumeSessionId] : []),
    ...(capabilities.permissionPrompts ? ['--permission-prompts', 'none'] : []),
    ...(capabilities.effort ? ['--effort', 'medium'] : []),
  ];
  if (args.some((arg) => forbiddenArgumentPatterns.some((pattern) => pattern.test(arg)))) {
    throw new Error('Claude Host Eval forbids dangerous permission bypass');
  }
  return { executable: options.executable ?? 'claude', args, cwd: options.workspace };
}

function isConnectionFailure(output: string): boolean {
  return [
    /\b(?:ECONNREFUSED|ECONNRESET|ENETUNREACH|ENOTFOUND|ETIMEDOUT)\b/iu,
    /websocket.{0,80}(?:closed|error|failed)/iu,
    /tls.{0,80}(?:certificate|error|handshake)/iu,
  ].some((pattern) => pattern.test(output));
}

function isAuthFailure(output: string): boolean {
  return [
    /\b(?:invalid|missing|expired|no)[ _-]?(?:api[ _-]?key|token|credentials?)\b/iu,
    /authentication (?:failed|required|error)/iu,
    /\bunauthorized\b/iu,
    /\b401\b/u,
    /please (?:log ?in|run \/login)/iu,
    /oauth (?:token|error|expired)/iu,
    /credit balance/iu,
  ].some((pattern) => pattern.test(output));
}

/** Bounded real-process transport; classification stays independent of the model reply. */
export async function runBoundedClaudeProcess(options: {
  invocation: ClaudeProcessInvocation;
  prompt: string;
  signal: AbortSignal;
  maxOutputBytes: number;
}): Promise<ClaudeProcessCapture> {
  if (
    !Number.isInteger(options.maxOutputBytes) ||
    options.maxOutputBytes < 1 ||
    options.maxOutputBytes > maximumHostOutputBytes
  ) {
    throw new Error(
      `Host process output limit must be an integer from 1 to ${maximumHostOutputBytes}`,
    );
  }
  const executable = await whichCommand(options.invocation.executable, {
    cwd: options.invocation.cwd,
  });
  if (!executable) return { kind: 'transport-failure', reason: 'process-unavailable' };
  const result = await execa(executable, options.invocation.args, {
    cwd: options.invocation.cwd,
    env: options.invocation.env ?? createClaudeEnvironment(),
    extendEnv: false,
    input: options.prompt,
    cancelSignal: options.signal,
    forceKillAfterDelay: 1_000,
    killDescendants: true,
    maxBuffer: options.maxOutputBytes,
    reject: false,
  });
  if (result.isCanceled) return { kind: 'transport-failure', reason: 'canceled' };
  if (result.code === 'ENOENT') return { kind: 'transport-failure', reason: 'process-unavailable' };
  if (
    Buffer.byteLength(result.stdout) >= options.maxOutputBytes ||
    Buffer.byteLength(result.stderr) >= options.maxOutputBytes
  ) {
    return { kind: 'evaluator-failure', reason: 'output-limit' };
  }
  if (result.exitCode !== 0) {
    const output = `${result.stdout}\n${result.stderr}`;
    if (isAuthFailure(output)) return { kind: 'transport-failure', reason: 'auth' };
    if (isConnectionFailure(output)) return { kind: 'transport-failure', reason: 'connection' };
    return {
      kind: 'evaluator-failure',
      reason: 'host-exit',
      exitCode: result.exitCode ?? null,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  }
  return { kind: 'completed', exitCode: 0, stdout: result.stdout, stderr: result.stderr };
}
