import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { hostSearchPath } from '../../support/host-search-path.js';
import { hostTurnVariable } from '../../support/host-turn-variable.js';

const inheritedEnvironmentKeys = new Set([
  'PATH',
  'HOME',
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

/** OpenCode isolation variables; every value points inside the disposable fixture. */
const openCodeEnvironmentKeys = new Set([
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
]);

const harnessEnvironmentKeys = new Set([
  'HARNESS_MEMORY_HOME',
  'HARNESS_PERSONAL_HOME',
  'HARNESS_REPOSITORY_ROOT',
  'HARNESS_RELEASE_ARTIFACT',
  'HARNESS_EXPECTED_PACKAGE_SHA256',
  hostTurnVariable,
]);

/** The custom provider key keeps its operator name for the evaluator and a neutral Host name. */
const customProviderKey = { evaluator: 'OPENCODE_EVAL_API_KEY', host: 'OPENAI_COMPATIBLE_API_KEY' };

function hostSecretName(name: string): string {
  return name === customProviderKey.evaluator ? customProviderKey.host : name;
}

function allowedEnvironmentKey(key: string): boolean {
  if (
    inheritedEnvironmentKeys.has(key) ||
    openCodeEnvironmentKeys.has(key) ||
    harnessEnvironmentKeys.has(key)
  )
    return true;
  if (!/^HARNESS_TEST_[A-Z0-9_]+$/u.test(key)) return false;
  return !/(?:SECRET|TOKEN|PASSWORD|CREDENTIAL|COOKIE|PRIVATE|AUTH|API_KEY)/u.test(key);
}

/**
 * Only explicitly secret-shaped variable names may be forwarded as provider
 * credentials. Isolation/config variables (`OPENCODE_CONFIG`, `HOME`, `PATH`,
 * `XDG_*`, temp dirs, Harness fixture names) can never enter the provider list,
 * even when a caller names them explicitly.
 */
const providerSecretNamePattern = /(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|ACCESS_KEY)/u;
const forbiddenProviderNamePattern =
  /^(?:OPENCODE_CONFIG|HOME|PATH|TMPDIR|TEMP|TMP|XDG_[A-Z0-9_]*|OPENCODE_EVAL_PROVIDER_ENV|OPENCODE_EVAL_PROVIDER_ID|OPENCODE_EVAL_BASE_URL|HARNESS_[A-Z0-9_]*)$/u;

/** Explicitly named provider secrets from `OPENCODE_EVAL_PROVIDER_ENV` (comma/space list). */
export function providerEnvironmentNames(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  return raw
    .split(/[,\s]+/u)
    .filter(
      (name) =>
        /^[A-Za-z_][A-Za-z0-9_]*$/u.test(name) &&
        !forbiddenProviderNamePattern.test(name) &&
        providerSecretNamePattern.test(name),
    );
}

/**
 * Build the complete child environment; never merge the ambient environment
 * implicitly. `OPENCODE_CONFIG` is never inherited (an external config path must
 * not reach the child); fixture isolation uses the XDG directories only. Provider
 * secrets are forwarded only when their variable names are explicitly listed in
 * `OPENCODE_EVAL_PROVIDER_ENV` and are secret-shaped; isolation/config variables
 * are rejected even when named. Values are never persisted to evidence and the
 * OpenCode artifact helper redacts them from captured output. Evaluator settings
 * (`HARNESS_EVAL_*`, `OPENCODE_EVAL_*`) never reach the Host, so the forwarded
 * custom provider key is renamed `OPENAI_COMPATIBLE_API_KEY`.
 */
export function createOpenCodeEnvironment(
  overrides: NodeJS.ProcessEnv = {},
  ambient: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const source of [ambient, overrides]) {
    for (const [key, value] of Object.entries(source)) {
      if (allowedEnvironmentKey(key) && typeof value === 'string') environment[key] = value;
    }
  }
  const names = providerEnvironmentNames(
    overrides.OPENCODE_EVAL_PROVIDER_ENV ?? ambient.OPENCODE_EVAL_PROVIDER_ENV,
  );
  for (const name of names) {
    const value = overrides[name] ?? ambient[name];
    if (typeof value === 'string') environment[hostSecretName(name)] = value;
  }
  return environment;
}

/** Candidate-only PATH shims so `krx`/`kyrbis` resolve to the exact candidate. */
function writeOpenCodeShims(root: string): string {
  const shimDir = join(root, 'shim');
  const packageRoot = join(root, 'candidate');
  mkdirSync(shimDir, { recursive: true });
  for (const name of ['krx', 'kyrbis']) {
    const shim = join(shimDir, name);
    writeFileSync(
      shim,
      `#!/bin/sh\nexec "${process.execPath}" "${packageRoot}/bin/${name}.mjs" "$@"\n`,
    );
    chmodSync(shim, 0o755);
  }
  return shimDir;
}

/** Host TMPDIR of one disposable OpenCode run root, outside its repository. */
export function openCodeTempDir(root: string): string {
  return join(root, 'opencode-tmp');
}

/**
 * OpenCode fixture isolation: XDG config/data/state/cache all point inside the
 * disposable root, and TMPDIR/TEMP/TMP point at `<root>/opencode-tmp` outside the
 * repository so host scratch files (e.g. standalone `.bun-*.dylib`) never enter
 * the snapshot byte budget. `XDG_CONFIG_HOME` stays at `<home>/.config` so the
 * host config lookup aligns with the installer's fixed `$HOME/.config/opencode`
 * entry. No ambient credential is symlinked; real provider auth must be
 * explicitly named.
 */
export function prepareOpenCodeFixtureEnv(setup: {
  root: string;
  repo: string;
  model: string;
}): NodeJS.ProcessEnv {
  const configHome = join(setup.root, 'home', '.config');
  const tempDir = openCodeTempDir(setup.root);
  const directories = {
    XDG_CONFIG_HOME: configHome,
    XDG_DATA_HOME: join(setup.root, 'opencode-data'),
    XDG_STATE_HOME: join(setup.root, 'opencode-state'),
    XDG_CACHE_HOME: join(setup.root, 'opencode-cache'),
  };
  for (const directory of [...Object.values(directories), tempDir]) {
    mkdirSync(directory, { recursive: true });
  }
  writeOpenCodeProviderConfig(configHome, setup.model);
  const shimDir = writeOpenCodeShims(setup.root);
  return {
    ...directories,
    TMPDIR: tempDir,
    TEMP: tempDir,
    TMP: tempDir,
    PATH: hostSearchPath([shimDir, process.env.PATH, dirname(process.execPath)]),
  };
}

/**
 * Minimal explicit opt-in provider config, never inheriting `OPENCODE_CONFIG`.
 * The opt-in is triggered by the non-secret config names; when either
 * `OPENCODE_EVAL_PROVIDER_ID` or `OPENCODE_EVAL_BASE_URL` is present, all three
 * provider names (including `OPENCODE_EVAL_API_KEY`) are required and a partial
 * configuration fails closed. A lone forwarded API key stays ordinary secret
 * forwarding. The provider id must match the selected `provider/model` prefix,
 * the baseURL must be https, the package is fixed to the OpenAI-compatible
 * adapter, and the API key is referenced as `{env:OPENAI_COMPATIBLE_API_KEY}` — the
 * bare secret is never written to disk.
 */
function writeOpenCodeProviderConfig(configHome: string, model: string): void {
  const providerId = process.env.OPENCODE_EVAL_PROVIDER_ID ?? '';
  const baseURL = process.env.OPENCODE_EVAL_BASE_URL ?? '';
  const apiKey = process.env[customProviderKey.evaluator] ?? '';
  if (providerId === '' && baseURL === '') return;
  if (providerId === '' || baseURL === '' || apiKey === '') {
    throw new Error(
      'OpenCode custom provider fixture requires OPENCODE_EVAL_PROVIDER_ID, OPENCODE_EVAL_BASE_URL, and OPENCODE_EVAL_API_KEY together',
    );
  }
  const separator = model.indexOf('/');
  if (separator <= 0 || separator === model.length - 1) {
    throw new Error(
      'OpenCode custom provider fixture requires an explicit provider/model selection',
    );
  }
  if (model.slice(0, separator) !== providerId) {
    throw new Error('OpenCode custom provider id must match the selected model provider prefix');
  }
  let url: URL;
  try {
    url = new URL(baseURL);
  } catch {
    throw new Error('OpenCode custom provider baseURL must be an https URL');
  }
  if (url.protocol !== 'https:') {
    throw new Error('OpenCode custom provider baseURL must be an https URL');
  }
  const configDir = join(configHome, 'opencode');
  mkdirSync(configDir, { recursive: true });
  const config = {
    providers: {
      [providerId]: {
        package: 'aisdk:@ai-sdk/openai-compatible',
        settings: { baseURL, apiKey: `{env:${customProviderKey.host}}` },
        models: { [model.slice(separator + 1)]: {} },
      },
    },
  };
  writeFileSync(join(configDir, 'opencode.json'), `${JSON.stringify(config, null, 2)}\n`);
}
