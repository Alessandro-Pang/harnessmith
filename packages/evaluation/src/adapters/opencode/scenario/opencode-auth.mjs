/**
 * OpenCode auth/env isolation and product installation for one disposable
 * behavior fixture. XDG config/data/state/cache point inside the run root;
 * provider credentials are never symlinked from ambient host state — real
 * provider auth must be explicitly named through `OPENCODE_EVAL_PROVIDER_ENV`
 * (see opencode-environment). The shared fixture workspace injects this binding.
 */
import { join } from 'node:path';
import { prepareOpenCodeFixtureEnv } from '../opencode-environment.ts';

/**
 * @param {import('../../../scenarios/fixtures/fixture-types.mjs').FixtureConfig} config
 * @param {Record<string, string>} commonEnv
 * @param {(path: string) => void} setConfigHome
 * @param {{ model: string, envOverrides: Record<string, string> }} state
 */
export function installOpenCodeHarness(config, commonEnv, setConfigHome, state) {
  const { nodeBin, outerBin, repo, home, runRoot, commonRuntime } = config;
  const fixtureEnv = prepareOpenCodeFixtureEnv({ root: runRoot, repo, model: state.model });
  Object.assign(state.envOverrides, fixtureEnv);
  setConfigHome(join(home, '.config'));
  commonRuntime.checked(
    nodeBin,
    [outerBin, 'install', '--agent', 'opencode', '--project', repo, '--yes', '--json'],
    { env: { ...commonEnv, HOME: home, ...fixtureEnv } },
  );
}
