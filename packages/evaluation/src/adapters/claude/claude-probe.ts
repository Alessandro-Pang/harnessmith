import { execa } from 'execa';
import { whichCommand } from 'which-command';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import type { HostProbeResult } from '../host-adapter.js';
import type { ClaudeCapabilityFlags } from './claude-transport.js';

export type ClaudeProbeResult =
  | { available: true; version: string; capabilities: ClaudeCapabilityFlags }
  | { available: false; reason: string };

export type ClaudeProbeCommand = (
  executable: string,
  args: string[],
) => Promise<{ exitCode: number | undefined; stdout: string; stderr: string }>;

const defaultProbeCommand: ClaudeProbeCommand = async (executable, args) => {
  const result = await execa(executable, args, {
    cwd: repositoryRoot,
    timeout: 10_000,
    maxBuffer: 256 * 1024,
    reject: false,
  });
  return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
};

/** Flags the execution contract requires; older CLIs fail closed instead of guessing. */
const requiredHelpFlags = [
  '-p',
  '--output-format',
  '--session-id',
  '--resume',
  '--permission-mode',
];

/**
 * Probe only: `claude --version` and `claude --help`. Never sends a prompt and
 * never calls the model. Optional flags (`--permission-prompts`, `--effort`)
 * are passed later only when the installed build advertises them.
 */
export async function probeClaudeCli(
  runCommand: ClaudeProbeCommand = defaultProbeCommand,
  locate: (name: string) => Promise<string | null> = async (name) =>
    (await whichCommand(name, { cwd: repositoryRoot })) ?? null,
): Promise<ClaudeProbeResult> {
  const executable = await locate('claude');
  if (!executable) return { available: false, reason: 'Claude Code CLI is unavailable' };
  const version = await runCommand(executable, ['--version']);
  if (version.exitCode !== 0 || !version.stdout.trim()) {
    return { available: false, reason: 'Claude Code CLI version probe failed' };
  }
  const help = await runCommand(executable, ['--help']);
  if (help.exitCode !== 0 || !help.stdout.trim()) {
    return { available: false, reason: 'Claude Code CLI help probe failed' };
  }
  const missing = requiredHelpFlags.filter((flag) => !help.stdout.includes(flag));
  if (missing.length > 0) {
    return {
      available: false,
      reason: `Claude Code CLI lacks required non-interactive flags: ${missing.join(', ')}`,
    };
  }
  return {
    available: true,
    version: version.stdout.trim(),
    capabilities: {
      permissionPrompts: help.stdout.includes('--permission-prompts'),
      effort: help.stdout.includes('--effort'),
    },
  };
}

/** Narrow a probe result to the shared HostAdapter probe contract. */
export function claudeProbeAsHostProbe(result: ClaudeProbeResult): HostProbeResult {
  return result.available
    ? { available: true, version: result.version }
    : { available: false, reason: result.reason };
}
