/**
 * Pure planning for the scripts coverage pipeline. The package.json stage scripts stay the
 * single source of truth; the runner only redirects each c8 invocation into a per-run temp
 * directory and switches every merge to c8's incremental mode. No coverage data is dropped.
 */

const SCRIPTS_COVERAGE_STAGES = [
  'preflight',
  'temp',
  'runner',
  'transport',
  'evidence',
  'eval-schema',
  'host-matrix',
  'contracts',
  'eval',
] as const;

export const C8_CONFIG_PREFIX = 'c8 -c config/c8.scripts.json';
export const RUN_TEMP_PREFIX = '.tmp-scripts-run-';
/** Shared temp directory still written by the independent package.json stage scripts. */
export const LEGACY_TEMP_DIRECTORY = '.tmp-scripts';

export interface StagePlan {
  name: string;
  commands: string[];
}

/** Read the ordered stage commands from package.json, failing loudly on drift. */
export function planStages(scripts: Record<string, unknown>): StagePlan[] {
  return SCRIPTS_COVERAGE_STAGES.map((name) => {
    const key = `test:scripts-coverage:${name}`;
    const script = scripts[key];
    if (typeof script !== 'string' || script.length === 0) {
      throw new Error(`scripts coverage plan is missing package.json script ${key}`);
    }
    const commands = script.split('&&').map((command) => command.trim());
    for (const command of commands) {
      assertC8Prefix(command, name);
    }
    return { name, commands };
  });
}

function assertC8Prefix(command: string, stage: string): void {
  if (!command.startsWith(`${C8_CONFIG_PREFIX} `)) {
    throw new Error(
      `scripts coverage stage ${stage} must start every command with "${C8_CONFIG_PREFIX} ": ${command}`,
    );
  }
}

/**
 * Redirect one c8 invocation into the current run directory and make its merge incremental.
 * CLI flags override the config file, so the shared legacy temp directory is never touched.
 */
export function withRunIsolation(command: string, runDirectory: string): string {
  assertC8Prefix(command, 'isolated');
  const suffix = command.slice(C8_CONFIG_PREFIX.length);
  return `${C8_CONFIG_PREFIX} --temp-directory "${runDirectory}" --merge-async${suffix}`;
}

/**
 * Temp entries a new run may sweep: only orphaned per-run directories left behind by
 * hard-killed runs. The pipeline lock guarantees no other full run is active, and only the
 * pipeline creates run-prefixed directories, so they are provably its own. The shared legacy
 * directory is still written by the independent package.json stages without the pipeline
 * lock and must never be swept.
 */
export function staleTempDirectories(entries: string[]): string[] {
  return entries.filter((entry) => entry.startsWith(RUN_TEMP_PREFIX));
}
