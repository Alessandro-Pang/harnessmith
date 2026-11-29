import { execa } from 'execa';
import { whichCommand } from 'which-command';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import type { HostProbeResult } from '../host-adapter.js';

export type OpenCodeProbeCommand = (
  executable: string,
  args: string[],
) => Promise<{ exitCode: number | undefined; stdout: string; stderr: string }>;

const defaultProbeCommand: OpenCodeProbeCommand = async (executable, args) => {
  const result = await execa(executable, args, {
    cwd: repositoryRoot,
    timeout: 10_000,
    maxBuffer: 256 * 1024,
    reject: false,
  });
  return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
};

/** Flags the execution contract requires; older CLIs fail closed instead of guessing. */
const requiredRunHelpFlags = ['--standalone', '--format', '--model', '--session', '--archived'];

/**
 * Probe only: `opencode --version` and `opencode run --help`. Never sends a prompt
 * and never calls the model. `--auto` is never probed for nor used.
 */
export async function probeOpenCodeCli(
  runCommand: OpenCodeProbeCommand = defaultProbeCommand,
  locate: (name: string) => Promise<string | null> = async (name) =>
    (await whichCommand(name, { cwd: repositoryRoot })) ?? null,
): Promise<HostProbeResult> {
  const executable = await locate('opencode');
  if (!executable) return { available: false, reason: 'OpenCode CLI is unavailable' };
  const version = await runCommand(executable, ['--version']);
  if (version.exitCode !== 0 || !version.stdout.trim()) {
    return { available: false, reason: 'OpenCode CLI version probe failed' };
  }
  const help = await runCommand(executable, ['run', '--help']);
  if (help.exitCode !== 0 || !help.stdout.trim()) {
    return { available: false, reason: 'OpenCode CLI run help probe failed' };
  }
  const missing = requiredRunHelpFlags.filter((flag) => !help.stdout.includes(flag));
  if (missing.length > 0) {
    return {
      available: false,
      reason: `OpenCode CLI lacks required non-interactive flags: ${missing.join(', ')}`,
    };
  }
  return { available: true, version: version.stdout.trim() };
}
