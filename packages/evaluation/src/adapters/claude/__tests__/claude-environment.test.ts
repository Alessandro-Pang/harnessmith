import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createClaudeEnvironment } from '../claude-environment.js';

const ambient = {
  PATH: '/usr/bin',
  ANTHROPIC_API_KEY: 'sk-ant-ambient',
  ANTHROPIC_AUTH_TOKEN: 'token-ambient',
  HARNESS_EVAL_OUTPUT_DIR: '/evaluator/runs/run-1',
};

test('provider credentials are never forwarded implicitly', () => {
  const environment = createClaudeEnvironment({}, ambient);

  assert.equal(environment.ANTHROPIC_API_KEY, undefined);
  assert.equal(environment.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(environment.PATH, '/usr/bin');
  assert.deepEqual(
    Object.keys(environment).filter((key) => key.includes('EVAL')),
    [],
  );
});

test('an explicitly declared provider credential is forwarded and nothing else', () => {
  const environment = createClaudeEnvironment(
    {},
    { ...ambient, CLAUDE_EVAL_PROVIDER_ENV: 'ANTHROPIC_API_KEY' },
  );

  assert.equal(environment.ANTHROPIC_API_KEY, 'sk-ant-ambient');
  assert.equal(environment.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(environment.CLAUDE_EVAL_PROVIDER_ENV, undefined);
});
