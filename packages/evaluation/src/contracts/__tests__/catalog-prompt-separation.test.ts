/**
 * Validity contract: every shipped text file is readable by the Host under
 * evaluation, so none may carry an agent-facing evaluation prompt verbatim.
 * Whitespace is ignored because Markdown line wrapping would otherwise hide a
 * copied prompt.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot } from '../../records/eval-fingerprint.js';

type Prompt = { source: string; text: string };
type Turn = { prompt?: string };

const minimumPromptLength = 6;
const unscannedShippedRoots = ['bin', 'dist'];
const textFile = /\.(md|ya?ml|txt|json)$/u;
const squash = (text: string) => text.replace(/\s+/gu, '').replace(/[。.!！?？]+$/u, '');

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(join(repositoryRoot, path), 'utf8')) as T;
}

function tagged(source: string, texts: Array<string | undefined>): Prompt[] {
  return texts
    .filter((text): text is string => typeof text === 'string')
    .map((text) => ({ source, text }));
}

function agentFacingPrompts(): Prompt[] {
  const catalog = 'packages/evaluation/catalog';
  const memory = readJson<{ scenarios: Array<{ promptVariants?: string[] }> }>(
    `${catalog}/memory/scenarios.v1.json`,
  );
  const behavior = readJson<{ scenarios: Array<{ prompt?: string }> }>(
    `${catalog}/behavior/scenarios.v1.json`,
  );
  const value = readJson<{ cells: Array<{ input?: { prompt?: string; turns?: Turn[] } }> }>(
    `${catalog}/value/value-corpus.v1.json`,
  );
  const heldOut = readJson<{ cases: Array<{ query?: string }> }>(
    `${catalog}/routing/prompt-route-corpus-held-out.v1.json`,
  );
  return [
    ...tagged(
      'memory',
      memory.scenarios.flatMap((scenario) => scenario.promptVariants ?? []),
    ),
    ...tagged(
      'behavior',
      behavior.scenarios.map((scenario) => scenario.prompt),
    ),
    ...tagged(
      'value',
      value.cells.flatMap((cell) => [
        cell.input?.prompt,
        ...(cell.input?.turns ?? []).map((turn) => turn.prompt),
      ]),
    ),
    ...tagged(
      'routing held-out',
      heldOut.cases.map((entry) => entry.query),
    ),
  ];
}

function shippedTextFiles(path: string): string[] {
  if (statSync(join(repositoryRoot, path)).isDirectory()) {
    return readdirSync(join(repositoryRoot, path)).flatMap((name) =>
      shippedTextFiles(join(path, name)),
    );
  }
  return textFile.test(path) ? [path] : [];
}

test('no shipped text file carries an agent-facing evaluation prompt verbatim', () => {
  const shipped = readJson<{ files: string[] }>('package.json')
    .files.filter(
      (entry) =>
        !unscannedShippedRoots.some((root) => entry === root || entry.startsWith(`${root}/`)),
    )
    .flatMap(shippedTextFiles)
    .map((path) => ({ path, text: squash(readFileSync(join(repositoryRoot, path), 'utf8')) }));
  const prompts = agentFacingPrompts().filter(
    ({ text }) => squash(text).length >= minimumPromptLength,
  );
  assert.ok(shipped.length >= 40, `shipped files moved: only ${shipped.length} files scanned`);
  assert.ok(prompts.length >= 120, `prompt fields moved: only ${prompts.length} prompts checked`);
  const leaks = prompts.flatMap(({ source, text }) =>
    shipped
      .filter((file) => file.text.includes(squash(text)))
      .map((file) => `${source}: ${file.path}: ${text}`),
  );
  assert.deepEqual(leaks, []);
});
