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
  hostTurnVariable,
]);

/**
 * Provider credentials are never forwarded implicitly. An evaluated Host may run
 * arbitrary commands (`Bash(node:*)` is part of the candidate contract), so an
 * ambient API key would be readable by the candidate itself. The evaluator must
 * name the exact keys it authorizes through `CLAUDE_EVAL_PROVIDER_ENV`
 * (comma-separated); the declaration itself never reaches the Host.
 */
const providerCredentialKeys = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']);

function providerCredentialDeclared(key: string, sources: NodeJS.ProcessEnv[]): boolean {
  for (const source of sources) {
    const declared = source.CLAUDE_EVAL_PROVIDER_ENV;
    if (typeof declared !== 'string') continue;
    if (declared.split(',').some((name) => name.trim() === key)) return true;
  }
  return false;
}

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
      if (typeof value !== 'string') continue;
      if (providerCredentialKeys.has(key)) {
        if (providerCredentialDeclared(key, [ambient, overrides])) environment[key] = value;
        continue;
      }
      if (allowedEnvironmentKey(key)) environment[key] = value;
    }
  }
  return environment;
}
