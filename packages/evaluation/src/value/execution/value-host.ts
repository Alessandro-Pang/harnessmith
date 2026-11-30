import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { execa } from 'execa';
import { whichCommand } from 'which-command';

export type ValueHostProbe =
  | { available: true; hostId: 'codex'; hostVersion: string }
  | { available: false; hostId: 'codex'; reason: 'transport-unavailable' | 'host-auth-missing' };

export interface ValueHostProbeDependencies {
  which?: (command: string) => Promise<string | null>;
  version?: (executable: string) => Promise<string>;
  authExists?: () => boolean;
}

function defaultAuthExists(): boolean {
  const codexHome = process.env.CODEX_HOME ?? join(process.env.HOME ?? '', '.codex');
  return codexHome !== '' && existsSync(join(codexHome, 'auth.json'));
}

/**
 * Probe the real Codex Host without running any scenario. Missing binary or credentials produce
 * an honest availability reason; the runner then records not-measured instead of a fake baseline.
 */
export async function probeValueHost(
  dependencies: ValueHostProbeDependencies = {},
): Promise<ValueHostProbe> {
  const which = dependencies.which ?? ((command: string) => whichCommand(command));
  const executable = await which('codex');
  if (!executable) return { available: false, hostId: 'codex', reason: 'transport-unavailable' };
  const version =
    dependencies.version ??
    (async (path: string) => {
      const result = await execa(path, ['--version'], { timeout: 10_000, reject: false });
      if (result.exitCode !== 0 || !result.stdout.trim()) {
        throw new Error('Codex CLI version probe failed');
      }
      return result.stdout.trim();
    });
  let hostVersion: string;
  try {
    hostVersion = await version(executable);
  } catch {
    return { available: false, hostId: 'codex', reason: 'transport-unavailable' };
  }
  const authExists = dependencies.authExists ?? defaultAuthExists;
  if (!authExists()) return { available: false, hostId: 'codex', reason: 'host-auth-missing' };
  return { available: true, hostId: 'codex', hostVersion };
}
