/**
 * Opt-in custom provider fixture regressions. The minimal fixture config is
 * written only when the provider config names opt in (and then all three
 * OPENCODE_EVAL_* provider names are required), never inherits OPENCODE_CONFIG,
 * never writes the bare API key, and fails closed on partial/mismatched/non-https
 * configuration. Synthetic values only.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { createOpenCodeEnvironment, prepareOpenCodeFixtureEnv } from '../opencode-environment.js';

const PROVIDER_KEYS = [
  'OPENCODE_EVAL_PROVIDER_ID',
  'OPENCODE_EVAL_BASE_URL',
  'OPENCODE_EVAL_API_KEY',
] as const;

const SYNTHETIC_KEY = 'fixture-provider-key-0123456789abcdef';

function withProviderEnv(
  values: Partial<Record<(typeof PROVIDER_KEYS)[number], string>>,
  fn: () => void,
) {
  const previous = PROVIDER_KEYS.map((key) => process.env[key]);
  for (const key of PROVIDER_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(values)) process.env[key] = value;
  try {
    fn();
  } finally {
    PROVIDER_KEYS.forEach((key, index) => {
      const value = previous[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
  }
}

const fullConfig = {
  OPENCODE_EVAL_PROVIDER_ID: 'ali-bailian',
  OPENCODE_EVAL_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  OPENCODE_EVAL_API_KEY: SYNTHETIC_KEY,
};
const model = 'ali-bailian/deepseek-v4.1-flash-1017';

function fixtureEnv(
  values: Partial<Record<(typeof PROVIDER_KEYS)[number], string>>,
  selected = model,
) {
  const root = temporaryDirectory();
  let env: NodeJS.ProcessEnv = {};
  withProviderEnv(values, () => {
    env = prepareOpenCodeFixtureEnv({ root, repo: join(root, 'repo'), model: selected });
  });
  return { root, env };
}

test('all three provider names write the minimal fixture config without the bare secret', () => {
  const { root } = fixtureEnv(fullConfig);
  const configPath = join(root, 'home', '.config', 'opencode', 'opencode.json');
  assert.ok(existsSync(configPath));
  const raw = readFileSync(configPath, 'utf8');
  assert.ok(!raw.includes(SYNTHETIC_KEY), 'bare API key must never be written to the fixture');
  const config = JSON.parse(raw);
  assert.deepEqual(Object.keys(config.providers), ['ali-bailian']);
  const provider = config.providers['ali-bailian'];
  assert.equal(provider.package, 'aisdk:@ai-sdk/openai-compatible');
  assert.equal(provider.settings.baseURL, fullConfig.OPENCODE_EVAL_BASE_URL);
  assert.equal(provider.settings.apiKey, '{env:OPENAI_COMPATIBLE_API_KEY}');
  assert.deepEqual(provider.models, { 'deepseek-v4.1-flash-1017': {} });
});

test('no provider names keeps the default fixture free of any host config', () => {
  const { root } = fixtureEnv({});
  assert.ok(!existsSync(join(root, 'home', '.config', 'opencode', 'opencode.json')));
});

test('a lone forwarded API key is ordinary secret forwarding, not a config opt-in', () => {
  const { root } = fixtureEnv({ OPENCODE_EVAL_API_KEY: SYNTHETIC_KEY });
  assert.ok(!existsSync(join(root, 'home', '.config', 'opencode', 'opencode.json')));
});

test('partial provider configuration fails closed', () => {
  for (const missing of PROVIDER_KEYS) {
    const values = { ...fullConfig };
    delete values[missing];
    assert.throws(() => fixtureEnv(values), /together/u, missing);
  }
  assert.throws(
    () => fixtureEnv({ ...fullConfig, OPENCODE_EVAL_API_KEY: '' }),
    /together/u,
    'empty values count as missing',
  );
});

test('provider id must match the selected model prefix and the model must be provider/model', () => {
  assert.throws(() => fixtureEnv(fullConfig, 'other-provider/model-x'), /provider prefix/u);
  assert.throws(() => fixtureEnv(fullConfig, 'deepseek-v4.1-flash-1017'), /provider\/model/u);
  assert.throws(() => fixtureEnv(fullConfig, 'ali-bailian/'), /provider\/model/u);
});

test('baseURL must be a valid https URL', () => {
  assert.throws(
    () => fixtureEnv({ ...fullConfig, OPENCODE_EVAL_BASE_URL: 'http://dashscope.aliyuncs.com/v1' }),
    /https/u,
  );
  assert.throws(() => fixtureEnv({ ...fullConfig, OPENCODE_EVAL_BASE_URL: 'not a url' }), /https/u);
});

test('provider config names stay with the evaluator; the forwarded key gets a neutral Host name', () => {
  const env = createOpenCodeEnvironment(
    { OPENCODE_EVAL_PROVIDER_ID: 'ali-bailian', OPENCODE_EVAL_BASE_URL: 'https://example.test/v1' },
    { OPENCODE_EVAL_API_KEY: SYNTHETIC_KEY },
  );
  assert.equal(env.OPENCODE_EVAL_PROVIDER_ID, undefined);
  assert.equal(env.OPENCODE_EVAL_BASE_URL, undefined);
  assert.equal(env.OPENAI_COMPATIBLE_API_KEY, undefined, 'no implicit API key passthrough');
  const forwarded = createOpenCodeEnvironment(
    { OPENCODE_EVAL_PROVIDER_ENV: 'OPENCODE_EVAL_API_KEY' },
    { OPENCODE_EVAL_API_KEY: SYNTHETIC_KEY },
  );
  assert.equal(forwarded.OPENAI_COMPATIBLE_API_KEY, SYNTHETIC_KEY);
  assert.deepEqual(
    Object.keys(forwarded).filter((key) => key.includes('EVAL')),
    [],
  );
});

test('ambient OPENCODE_CONFIG never leaks into the custom provider fixture env', () => {
  const previous = process.env.OPENCODE_CONFIG;
  process.env.OPENCODE_CONFIG = '/external/user/opencode.json';
  try {
    const { env } = fixtureEnv(fullConfig);
    assert.equal(env.OPENCODE_CONFIG, undefined);
    const child = createOpenCodeEnvironment(env, process.env);
    assert.equal(child.OPENCODE_CONFIG, undefined);
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_CONFIG;
    else process.env.OPENCODE_CONFIG = previous;
  }
});
