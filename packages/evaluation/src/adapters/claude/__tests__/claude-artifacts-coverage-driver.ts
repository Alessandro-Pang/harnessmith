/**
 * Coverage driver: exercises claude-artifacts / claude-environment /
 * claude-outcome / claude-core pure functions under `node --import tsx` so the
 * bounded c8 scripts run measures them with the same transform as the CLI
 * subprocesses. Assertions live here; the paired vitest file only spawns it.
 * No model, network, or repository git operations run in this driver.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { EvaluationCase } from '../../../suites/registry/eval-suite-registry.js';
import { sanitizeAndBoundClaudeArtifact } from '../claude-artifacts.js';
import {
  CLAUDE_CORE_MEMORY_SCENARIOS,
  isClaudeCoreCase,
  isClaudeFreshSessionScenario,
} from '../claude-core.js';
import { createClaudeEnvironment } from '../claude-environment.js';
import { classifyClaudeAttempt } from '../claude-outcome.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

// --- sanitizeAndBoundClaudeArtifact: budget validation ---------------------
for (const budget of [0, -1, 255, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
  assert.throws(
    () => sanitizeAndBoundClaudeArtifact('payload', budget),
    /Invalid artifact byte budget/u,
  );
}

// --- passthrough below budget ----------------------------------------------
const small = sanitizeAndBoundClaudeArtifact('hello', 256);
assert.equal(small.truncated, false);
assert.equal(small.content, 'hello');
assert.equal(small.sanitizedBytes, 5);
assert.equal(small.omittedBytes, 0);
assert.equal(small.fullSanitizedSha256, sha256('hello'));
assert.equal(sanitizeAndBoundClaudeArtifact(12_345).content, '12345');
assert.equal(sanitizeAndBoundClaudeArtifact(null).content, 'null');
assert.equal(sanitizeAndBoundClaudeArtifact(undefined).content, 'undefined');

// --- secret redaction -------------------------------------------------------
const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----';
assert.equal(sanitizeAndBoundClaudeArtifact(pem).content, '[REDACTED PRIVATE KEY]');
const openssh = '-----BEGIN OPENSSH PRIVATE KEY-----\nkey\n-----END OPENSSH PRIVATE KEY-----';
assert.equal(sanitizeAndBoundClaudeArtifact(openssh).content, '[REDACTED PRIVATE KEY]');
assert.equal(
  sanitizeAndBoundClaudeArtifact('-----BEGIN PRIVATE KEY-----').content,
  '[REDACTED PRIVATE KEY HEADER]',
);
assert.equal(
  sanitizeAndBoundClaudeArtifact('-----BEGIN PGP PRIVATE KEY BLOCK-----').content,
  '[REDACTED PRIVATE KEY HEADER]',
);
assert.equal(
  sanitizeAndBoundClaudeArtifact('Authorization: Bearer abc.def.ghi').content,
  'Authorization: Bearer [REDACTED]',
);
const jsonSecrets =
  '{"access_token":"a","refresh-token":"b","id_token":"c","api_key":"d","password":"e","secret":"f","cookie":"g"}';
const redactedJson = sanitizeAndBoundClaudeArtifact(jsonSecrets).content;
for (const value of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) {
  assert.ok(!redactedJson.includes(`"${value}"`), `leaked ${value}`);
}
assert.equal((redactedJson.match(/\[REDACTED\]/gu) ?? []).length, 7);
const query = 'password=p1&token=t1&secret=s1&cookie=c1&api_key=k1&api-key=k2';
const redactedQuery = sanitizeAndBoundClaudeArtifact(query).content;
assert.ok(!redactedQuery.includes('p1') && !redactedQuery.includes('k2'));
assert.equal((redactedQuery.match(/=\[REDACTED\]/gu) ?? []).length, 6);
const tokens = [
  `AKIA${'A'.repeat(16)}`,
  `github_pat_${'a'.repeat(24)}`,
  `ghp_${'b'.repeat(24)}`,
  `npm_${'c'.repeat(36)}`,
  `glpat-${'d'.repeat(24)}`,
  `AIza${'e'.repeat(35)}`,
  `sk_live_${'f'.repeat(24)}`,
  `xoxb-${'1'.repeat(24)}`,
  `sk-${'g'.repeat(12)}`,
];
for (const token of tokens) {
  assert.equal(sanitizeAndBoundClaudeArtifact(token).content, '[REDACTED TOKEN]', token);
}

// --- truncation keeps head/tail and the full digest -------------------------
const long = 'x'.repeat(10_000);
const bounded = sanitizeAndBoundClaudeArtifact(long, 1024);
assert.equal(bounded.truncated, true);
assert.equal(bounded.sanitizedBytes, 10_000);
assert.equal(bounded.fullSanitizedSha256, sha256(long));
assert.ok(Buffer.byteLength(bounded.content) <= 1024);
assert.ok(bounded.content.includes('[TRUNCATED full_sanitized_sha256='));
assert.ok(bounded.content.startsWith('xxxx'));
assert.ok(bounded.content.endsWith('xxxx'));
assert.equal(
  bounded.omittedBytes,
  10_000 -
    Buffer.byteLength(bounded.content.split('\n[TRUNCATED')[0] ?? '') -
    Buffer.byteLength(bounded.content.split(']\n').at(-1) ?? ''),
);
const multibyte = sanitizeAndBoundClaudeArtifact('中文'.repeat(3000), 1024);
assert.equal(multibyte.truncated, true);
assert.ok(Buffer.byteLength(multibyte.content) <= 1024);
assert.ok(multibyte.content.startsWith('中文'));
assert.ok(multibyte.content.endsWith('中文'));
const minimum = sanitizeAndBoundClaudeArtifact('y'.repeat(5000), 256);
assert.equal(minimum.truncated, true);
assert.ok(Buffer.byteLength(minimum.content) <= 256);

// --- createClaudeEnvironment ------------------------------------------------
assert.deepEqual(createClaudeEnvironment({}, {}), {});
assert.equal(
  createClaudeEnvironment({ PATH: '/override' }, { PATH: '/ambient' }).PATH,
  '/override',
);
const inherited = createClaudeEnvironment(
  {},
  {
    PATH: '/usr/bin',
    HOME: '/home/u',
    CLAUDE_CONFIG_DIR: '/cfg',
    TMPDIR: '/tmp',
    TEMP: '/temp',
    TMP: '/t',
    LANG: 'C',
    LC_ALL: 'C',
    NO_COLOR: '1',
    SystemRoot: 'C:\\Windows',
    SYSTEMROOT: 'C:\\Windows',
    WINDIR: 'C:\\Windows',
    COMSPEC: 'cmd.exe',
    PATHEXT: '.EXE',
    AWS_SECRET_ACCESS_KEY: 'leak',
    GITHUB_TOKEN: 'leak',
    RANDOM_KEY: 'leak',
  },
);
assert.equal(inherited.AWS_SECRET_ACCESS_KEY, undefined);
assert.equal(inherited.GITHUB_TOKEN, undefined);
assert.equal(inherited.RANDOM_KEY, undefined);
assert.equal(inherited.LANG, 'C');
assert.equal(inherited.PATHEXT, '.EXE');
const harness = createClaudeEnvironment({
  HARNESS_MEMORY_HOME: '/m',
  HARNESS_PERSONAL_HOME: '/p',
  HARNESS_REPOSITORY_ROOT: '/r',
  HARNESS_RELEASE_ARTIFACT: '/a.tgz',
  HARNESS_EXPECTED_PACKAGE_SHA256: '0'.repeat(64),
  ANTHROPIC_API_KEY: 'sk-ant-explicit',
  CLAUDE_EVAL_PROVIDER_ENV: 'ANTHROPIC_API_KEY',
  HARNESS_EVAL_FIXTURE: 'ok',
  HARNESS_TEST_MODE: 'ok',
  HARNESS_EVAL_SECRET_TOKEN: 'leak',
  HARNESS_TEST_API_KEY: 'leak',
  HARNESS_OTHER: 'leak',
  harness_eval_lowercase: 'leak',
});
assert.equal(harness.HARNESS_MEMORY_HOME, '/m');
assert.equal(harness.ANTHROPIC_API_KEY, 'sk-ant-explicit');
assert.equal(harness.HARNESS_EVAL_FIXTURE, undefined);
assert.equal(harness.HARNESS_TEST_MODE, 'ok');
assert.equal(harness.HARNESS_EVAL_SECRET_TOKEN, undefined);
assert.equal(harness.HARNESS_TEST_API_KEY, undefined);
assert.equal(harness.HARNESS_OTHER, undefined);
assert.equal(harness.harness_eval_lowercase, undefined);
assert.equal(createClaudeEnvironment({ PATH: undefined }, {}).PATH, undefined);

// --- classifyClaudeAttempt --------------------------------------------------
assert.deepEqual(classifyClaudeAttempt('passed', false), {
  outcome: 'passed',
  termination: 'completed',
});
assert.deepEqual(classifyClaudeAttempt('behavior-failed', false), {
  outcome: 'behavior-failed',
  termination: 'completed',
});
assert.deepEqual(classifyClaudeAttempt('infra-inconclusive', false), {
  outcome: 'infra-inconclusive',
  termination: 'transport-failure',
});
assert.deepEqual(classifyClaudeAttempt('evaluator-inconclusive', false), {
  outcome: 'evaluator-inconclusive',
  termination: 'semantic-review-required',
});
assert.deepEqual(classifyClaudeAttempt('passed', true), {
  outcome: 'evaluator-failed',
  termination: 'evaluator-failure',
});
assert.deepEqual(classifyClaudeAttempt('unexpected-outcome', false), {
  outcome: 'evaluator-failed',
  termination: 'evaluator-failure',
});

// --- Core subset predicates -------------------------------------------------
const memoryCase = (sourceId: string): EvaluationCase => ({
  id: `memory:${sourceId}:0`,
  family: 'memory',
  sourceId,
  promptVariant: 0,
  implemented: true,
  requirements: [],
});
for (const scenarioId of CLAUDE_CORE_MEMORY_SCENARIOS) {
  assert.equal(isClaudeCoreCase(memoryCase(scenarioId)), true);
}
assert.equal(isClaudeCoreCase(memoryCase('handoff')), false);
assert.equal(isClaudeCoreCase({ ...memoryCase('one-shot-request'), family: 'behavior' }), false);
assert.equal(isClaudeFreshSessionScenario('cross-session-recall'), true);
assert.equal(isClaudeFreshSessionScenario('one-shot-request'), false);

process.stdout.write('OK claude-artifacts-coverage\n');
