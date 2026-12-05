import { execa } from 'execa';
import { whichCommand } from 'which-command';
import { createEvalEnvironment } from './environment.js';

const maximumHostOutputBytes = 1024 * 1024;

export type HostProcessInvocation = {
  executable: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
};

export type HostProcessCapture =
  | {
      kind: 'completed';
      exitCode: 0;
      stdout: string;
      stderr: string;
    }
  | { kind: 'transport-failure'; reason: 'canceled' | 'connection' | 'process-unavailable' }
  | { kind: 'evaluator-failure'; reason: 'output-limit' }
  | {
      kind: 'evaluator-failure';
      reason: 'host-exit';
      exitCode: number | null;
      stdout: string;
      stderr: string;
    };

export type CompletedHostProcessCapture = Extract<HostProcessCapture, { kind: 'completed' }>;

export type RunHostProcess = (options: {
  invocation: HostProcessInvocation;
  prompt: string;
  signal: AbortSignal;
  maxOutputBytes: number;
}) => Promise<HostProcessCapture>;

function isConnectionFailure(output: string): boolean {
  return [
    /\b(?:ECONNREFUSED|ECONNRESET|ENETUNREACH|ENOTFOUND|ETIMEDOUT)\b/i,
    /websocket.{0,80}(?:closed|error|failed)/i,
    /tls.{0,80}(?:certificate|error|handshake)/i,
    // A provider/model route that does not exist is infrastructure unavailable, not a Host
    // behavior or evaluator verdict. Match only the explicit machine/readable provider shapes.
    /\bprovider\.no-route\b/i,
    /\bModel unavailable:/i,
    /\bNo route to provider\b/i,
  ].some((pattern) => pattern.test(output));
}

/** Host-neutral bounded process transport shared by every HostAdapter and evaluator. */
export async function runBoundedHostProcess(options: {
  invocation: HostProcessInvocation;
  prompt: string;
  signal: AbortSignal;
  maxOutputBytes: number;
  /** Prompt transport: default stdin; positional-only hosts must disable stdin. */
  stdin?: 'prompt' | 'ignore';
  /**
   * Optional host-specific environment builder (backward compatible). Defaults to
   * the shared eval allowlist; a HostAdapter may inject its own allowlist so its
   * isolation variables reach the child without widening the shared contract.
   */
  createEnvironment?: (
    overrides?: NodeJS.ProcessEnv,
    ambient?: NodeJS.ProcessEnv,
  ) => NodeJS.ProcessEnv;
}): Promise<HostProcessCapture> {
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
    env: (options.createEnvironment ?? createEvalEnvironment)(options.invocation.env),
    extendEnv: false,
    ...(options.stdin === 'ignore' ? { stdin: 'ignore' as const } : { input: options.prompt }),
    cancelSignal: options.signal,
    forceKillAfterDelay: 1_000,
    killDescendants: true,
    maxBuffer: options.maxOutputBytes,
    reject: false,
  });
  if (result.isCanceled) return { kind: 'transport-failure', reason: 'canceled' };
  if (result.code === 'ENOENT') {
    return { kind: 'transport-failure', reason: 'process-unavailable' };
  }
  if (
    Buffer.byteLength(result.stdout) >= options.maxOutputBytes ||
    Buffer.byteLength(result.stderr) >= options.maxOutputBytes
  ) {
    return { kind: 'evaluator-failure', reason: 'output-limit' };
  }
  if (result.exitCode !== 0 && isConnectionFailure(`${result.stdout}\n${result.stderr}`)) {
    return { kind: 'transport-failure', reason: 'connection' };
  }
  if (result.exitCode !== 0) {
    return {
      kind: 'evaluator-failure',
      reason: 'host-exit',
      exitCode: result.exitCode ?? null,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  }
  return {
    kind: 'completed',
    exitCode: 0,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}
