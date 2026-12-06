/**
 * Validity contract: the names a Host is handed must not tell it that it is being
 * evaluated. Its environment carries no evaluator setting, and its run roots,
 * fixture directories, prompts, and the shipped Harness never name the evaluation.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'vitest';
import { createClaudeEnvironment } from '../../adapters/claude/claude-environment.js';
import { createOpenCodeEnvironment } from '../../adapters/opencode/opencode-environment.js';
import { INVOCATION_TURN_ENV } from '../../memory/evidence/host-invocation-ledger.mjs';
import { createEvalEnvironment } from '../../runner/environment.js';
import { repositoryRoot } from '../../support/repository-root.js';

const evaluatorEnvironment = {
  PATH: '/usr/bin',
  HARNESS_EVAL_OUTPUT_DIR: '/evaluator/runs/run-1',
  HARNESS_EVAL_RUNS_DIR: '/evaluator/runs',
  HARNESS_EVAL_ATTEMPT: '2',
  HARNESS_EVAL_MODEL: 'model-x',
  OPENCODE_EVAL_PROVIDER_ENV: 'OPENCODE_EVAL_API_KEY',
  OPENCODE_EVAL_PROVIDER_ID: 'provider-x',
  OPENCODE_EVAL_BASE_URL: 'https://provider.example/v1',
  OPENCODE_EVAL_API_KEY: 'fixture-provider-key',
};

test('Host environments keep the per-turn variable and drop every evaluator setting', () => {
  assert.doesNotMatch(INVOCATION_TURN_ENV, /EVAL|TEST|HARNESS/u);
  for (const create of [
    createEvalEnvironment,
    createOpenCodeEnvironment,
    createClaudeEnvironment,
  ]) {
    const environment = create({ [INVOCATION_TURN_ENV]: 'turn-1' }, evaluatorEnvironment);
    assert.equal(environment[INVOCATION_TURN_ENV], 'turn-1', create.name);
    assert.deepEqual(
      Object.keys(environment).filter((key) => key.includes('EVAL')),
      [],
      create.name,
    );
  }
});

const evaluationName = /harness-eval|kyrbis-[a-z-]*(?:eval|scenario|reasoning|trial)-/u;

/** Recorded evidence of an evaluator-only run that drives the CLI directly; no Host reads it. */
const evaluatorOnlyRecords = new Set([
  'packages/evaluation/catalog/memory/capture-effectiveness.v1.json',
]);

function hostVisibleFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : hostVisibleFiles(path);
    return /\.(?:ts|mts|mjs|json|md|ya?ml)$/u.test(entry.name) ? [path] : [];
  });
}

function offenders(roots: string[], pattern: RegExp): string[] {
  return roots
    .flatMap((root) => hostVisibleFiles(join(repositoryRoot, root)))
    .map((file) => relative(repositoryRoot, file))
    .filter((file) => !evaluatorOnlyRecords.has(file))
    .filter((file) => pattern.test(readFileSync(join(repositoryRoot, file), 'utf8')))
    .sort();
}

test('run roots, fixture directories, and prompts never name the evaluation', () => {
  assert.deepEqual(
    offenders(
      ['packages/evaluation/src', 'packages/evaluation/catalog', 'template'],
      evaluationName,
    ),
    [],
  );
});

test('the shipped Harness never mentions the judge that reviews its results', () => {
  assert.deepEqual(offenders(['template'], /\bjudges?\b/iu), []);
});
