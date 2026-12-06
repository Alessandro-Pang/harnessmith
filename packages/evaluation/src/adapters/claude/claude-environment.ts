import { hostTurnVariable } from '../../support/host-turn-variable.js';

const inheritedEnvironmentKeys = new Set([
  'PATH',
  'HOME',
  'CLAUDE_CONFIG_DIR',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'NO_COLOR',
  'SystemRoot',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
]);

const harnessEnvironmentKeys = new Set([
  'HARNESS_MEMORY_HOME',
  'HARNESS_PERSONAL_HOME',
  'HARNESS_REPOSITORY_ROOT',
  'HARNESS_RELEASE_ARTIFACT',
  'HARNESS_EXPECTED_PACKAGE_SHA256',
  // Explicit auth passthrough for real runs only; the value is never persisted
  // to evidence and the artifact sanitizer redacts it from any captured output.
  'ANTHROPIC_API_KEY',
  hostTurnVariable,
]);

function allowedEnvironmentKey(key: string): boolean {
  if (inheritedEnvironmentKeys.has(key) || harnessEnvironmentKeys.has(key)) return true;
  if (!/^HARNESS_TEST_[A-Z0-9_]+$/u.test(key)) return false;
  return !/(?:SECRET|TOKEN|PASSWORD|CREDENTIAL|COOKIE|PRIVATE|AUTH|API_KEY)/u.test(key);
}

/**
 * Build the complete child environment; never merge the ambient environment implicitly.
 * Evaluator settings (`HARNESS_EVAL_*`) configure the evaluator and never reach the Host.
 */
export function createClaudeEnvironment(
  overrides: NodeJS.ProcessEnv = {},
  ambient: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const source of [ambient, overrides]) {
    for (const [key, value] of Object.entries(source)) {
      if (allowedEnvironmentKey(key) && typeof value === 'string') environment[key] = value;
    }
  }
  return environment;
}
