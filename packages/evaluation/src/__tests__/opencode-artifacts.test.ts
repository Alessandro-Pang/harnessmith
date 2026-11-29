/**
 * OpenCode provider-secret redaction regressions. Every literal value forwarded
 * through OPENCODE_EVAL_PROVIDER_ENV must be replaced before host-N.json or
 * process-error.json is persisted, including bare secrets that match no known
 * token pattern. Synthetic values only; never reads or prints real env secrets.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { createOpenCodeAdapter } from '../adapters/opencode/opencode-adapter.js';
import { attemptDirectory } from '../suites/eval-suite-evidence.js';
import {
  completedCapture,
  OPENCODE_SESSION,
  opencodeAttempt,
  opencodeContext,
  opencodeEntry,
  opencodeJsonl,
} from './opencode-test-helpers.js';
import { temporaryDirectory } from './run-fixture.js';

/** Deliberately matches none of the shared sanitizer's token patterns. */
const BARE_SECRET = 'opencode-provider-key-"-\\-\n-0123456789abcdef';

async function artifacts() {
  return import(
    // @ts-expect-error Plain ESM evaluator module.
    '../adapters/opencode/opencode-artifacts.mjs'
  );
}

test('forwarded provider secrets are collected and redacted before the shared sanitizer', async () => {
  const { forwardedProviderSecrets, redactForwardedSecrets, sanitizeAndBoundOpenCodeArtifact } =
    await artifacts();
  const overrides = {
    OPENCODE_EVAL_PROVIDER_ENV: 'OPENCODE_EVAL_API_KEY, OPENCODE_EVAL_OTHER_TOKEN',
    OPENCODE_EVAL_API_KEY: BARE_SECRET,
  };
  const ambient = { OPENCODE_EVAL_OTHER_TOKEN: 'second-bare-value-9876543210' };
  assert.deepEqual(forwardedProviderSecrets(overrides, ambient), [
    BARE_SECRET,
    'second-bare-value-9876543210',
  ]);
  assert.deepEqual(forwardedProviderSecrets({}, {}), []);
  const text = `auth failed for ${BARE_SECRET}; retry ${BARE_SECRET} later`;
  const redacted = redactForwardedSecrets(text, [BARE_SECRET]);
  assert.ok(!redacted.includes(BARE_SECRET));
  assert.equal(redacted.split('[REDACTED PROVIDER SECRET]').length - 1, 2);
  const artifact = sanitizeAndBoundOpenCodeArtifact(
    JSON.stringify({ capture: { stdout: `key=${BARE_SECRET}` } }),
    64 * 1024,
    overrides,
    ambient,
  );
  assert.ok(!artifact.content.includes(BARE_SECRET));
  assert.ok(!artifact.content.includes('second-bare-value-9876543210'));
  assert.ok(artifact.content.includes('[REDACTED PROVIDER SECRET]'));
});

test('host-N.json never persists a forwarded bare provider secret', async () => {
  const { runOpenCodeTurns } = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../adapters/opencode/opencode-turns.mjs'
  );
  const root = temporaryDirectory();
  const recordDir = join(root, 'records');
  mkdirSync(recordDir, { recursive: true });
  const env = {
    OPENCODE_EVAL_PROVIDER_ENV: 'OPENCODE_EVAL_API_KEY',
    OPENCODE_EVAL_API_KEY: BARE_SECRET,
  };
  const outputs = await runOpenCodeTurns({
    model: 'm',
    repo: root,
    env,
    scenarioSignal: new AbortController().signal,
    prompts: ['exact prompt'],
    recordDir,
    maxOutputBytes: 65_536,
    runProcess: async () =>
      completedCapture(
        opencodeJsonl({
          sessionId: OPENCODE_SESSION,
          text: `provider rejected ${BARE_SECRET}`,
        }),
      ),
  });
  assert.equal(outputs.length, 1);
  const persisted = readFileSync(join(recordDir, 'host-1.json'), 'utf8');
  assert.ok(!persisted.includes(BARE_SECRET), 'bare secret must not reach host evidence');
  assert.ok(persisted.includes('[REDACTED PROVIDER SECRET]'));
});

test('process-error.json never persists a forwarded bare provider secret', async () => {
  const previousNames = process.env.OPENCODE_EVAL_PROVIDER_ENV;
  const previousValue = process.env.OPENCODE_EVAL_TEST_SECRET;
  process.env.OPENCODE_EVAL_PROVIDER_ENV = 'OPENCODE_EVAL_TEST_SECRET';
  process.env.OPENCODE_EVAL_TEST_SECRET = BARE_SECRET;
  try {
    const context = opencodeContext();
    const entry = opencodeEntry('status-readonly');
    const result = await createOpenCodeAdapter({
      runProcess: async () => {
        throw new Error(`provider auth failed: ${BARE_SECRET}`);
      },
    }).execute(entry, opencodeAttempt(entry), context);
    assert.deepEqual(result, { outcome: 'evaluator-failed', termination: 'evaluator-failure' });
    const directory = attemptDirectory(context.outputDir, entry, 1);
    const errorPath = join(directory, 'process-error.json');
    assert.ok(existsSync(errorPath));
    const persisted = readFileSync(errorPath, 'utf8');
    assert.ok(!persisted.includes(BARE_SECRET), 'bare secret must not reach process errors');
    assert.ok(persisted.includes('[REDACTED PROVIDER SECRET]'));
    assert.match(JSON.parse(persisted).message, /provider auth failed/u);
  } finally {
    if (previousNames === undefined) delete process.env.OPENCODE_EVAL_PROVIDER_ENV;
    else process.env.OPENCODE_EVAL_PROVIDER_ENV = previousNames;
    if (previousValue === undefined) delete process.env.OPENCODE_EVAL_TEST_SECRET;
    else process.env.OPENCODE_EVAL_TEST_SECRET = previousValue;
  }
});
