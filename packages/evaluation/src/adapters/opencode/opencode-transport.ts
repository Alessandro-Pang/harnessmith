import { isAbsolute } from 'node:path';
import {
  type HostProcessInvocation,
  type RunHostProcess,
  runBoundedHostProcess,
} from '../../runner/host-process.js';
import { createOpenCodeEnvironment } from './opencode-environment.js';

export type RunOpenCodeProcess = RunHostProcess;

/** OpenCode session ids are opaque host identifiers (e.g. `ses_…`), never UUID assumptions. */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/u;

/**
 * Official non-interactive turn flags without the trailing prompt positional.
 * The behavior turn engine plans an invocation before the exact prompt is known;
 * `runHostCommand` appends the verbatim prompt as the final positional argument.
 */
export function buildOpenCodeTurnArgs(options: { model: string; sessionId?: string }): string[] {
  if (!options.model.trim()) throw new Error('OpenCode Host Eval requires an explicit model');
  if (options.sessionId !== undefined && !SESSION_ID_PATTERN.test(options.sessionId)) {
    throw new Error('OpenCode session ids must be opaque host identifiers');
  }
  const args = [
    'run',
    '--standalone',
    '--format',
    'json',
    '--model',
    options.model,
    ...(options.sessionId ? ['--session', options.sessionId] : []),
    '--archived',
  ];
  if (args.includes('--auto')) throw new Error('OpenCode Host Eval forbids --auto');
  return args;
}

/**
 * Official non-interactive contract (opencode v2.3.2): `opencode run --standalone
 * --format json --model <provider/model> [--session <id>] --archived <exact prompt>`.
 * The catalog prompt is passed verbatim as the trailing positional argument;
 * `--archived` remains a boolean flag and `--auto` is always forbidden.
 */
export function buildOpenCodeInvocation(options: {
  executable?: string;
  model: string;
  workspace: string;
  prompt: string;
  sessionId?: string;
}): HostProcessInvocation {
  if (!isAbsolute(options.workspace)) {
    throw new Error('OpenCode Host Eval requires an absolute workspace path');
  }
  if (typeof options.prompt !== 'string' || options.prompt.length === 0) {
    throw new Error('OpenCode Host Eval requires the exact catalog prompt');
  }
  const args = [...buildOpenCodeTurnArgs(options), options.prompt];
  return { executable: options.executable ?? 'opencode', args, cwd: options.workspace };
}

/** Bounded real-process transport with the OpenCode environment allowlist injected. */
export const runBoundedOpenCodeProcess: RunOpenCodeProcess = (options) =>
  runBoundedHostProcess({
    ...options,
    createEnvironment: createOpenCodeEnvironment,
    // OpenCode merges piped stdin with positional input; never duplicate the prompt.
    stdin: 'ignore',
  });
