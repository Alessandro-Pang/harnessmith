import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Codex auth isolation and product installation for one disposable fixture.
 * The shared fixture workspace injects this host binding; the evaluator never
 * imports adapter auth code from the host-neutral scenario layers.
 *
 * @param {import('../../../scenarios/fixtures/fixture-types.mjs').FixtureConfig} config
 * @param {Record<string, string>} commonEnv
 * @param {(path: string) => void} setConfigHome
 */
export function installCodexHarness(config, commonEnv, setConfigHome) {
  const { nodeBin, outerBin, repo, home, runRoot, commonRuntime } = config;
  const sourceCodexHome = process.env.CODEX_HOME ?? join(process.env.HOME ?? '', '.codex');
  const authPath = sourceCodexHome ? join(sourceCodexHome, 'auth.json') : '';
  if (!authPath || !existsSync(authPath)) {
    throw new Error('Current Codex authentication is unavailable');
  }
  const configHome = join(runRoot, 'codex-config');
  setConfigHome(configHome);
  mkdirSync(configHome, { recursive: true });
  symlinkSync(authPath, join(configHome, 'auth.json'));
  commonRuntime.checked(
    nodeBin,
    [outerBin, 'install', '--agent', 'codex', '--project', repo, '--yes', '--json'],
    { env: { ...commonEnv, HOME: home, CODEX_HOME: configHome } },
  );
}
