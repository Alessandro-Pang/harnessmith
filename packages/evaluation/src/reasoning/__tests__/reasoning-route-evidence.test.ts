// The reasoning route contract accepts the verified bootstrap's nested route:
// a real host runs bootstrap once and consumes route from its output, so the
// evaluator must not demand a hidden standalone route invocation. The original
// prompt, the fixture project binding, and the ordering stay mandatory.
// `$(pwd)` normalizes only with independent host-reported cwd proof equal to
// the fixture repo; every other expansion and every missing proof fails closed.

import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  extractNestedRouteReport,
  observeReasoningRouteEvidence,
  parseReasoningCandidateCommand,
  reasoningBootstrapIndex,
} from '../reasoning-route-evidence.js';
import type { ReasoningCommandTrace } from '../reasoning-types.js';

const prompt = 'fixture reasoning prompt';
const repo = '/tmp/fixture-root/repo';

const modes = [{ mode: 'problem-framing', activation: 'inferred' }];

function nestedBootstrapOutput(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 2,
    skill: '/tmp/fixture-root/home/.agents/skills/krx-harness/SKILL.md',
    route: { status: 'matched', reasoningModes: modes, rawQuery: [prompt], ...extra },
    projectSummary: { name: 'repo' },
  });
}

function entry(
  command: string,
  output: string,
  exitCode: number | null = 0,
  cwd?: string,
): ReasoningCommandTrace[number] {
  return { command, exitCode, output, ...(cwd === undefined ? {} : { cwd }) };
}

const literalBootstrap = `krx bootstrap --project ${repo} --detail brief --json '${prompt}'`;
const pwdBootstrap = `krx bootstrap --project "$(pwd)" --detail brief --json '${prompt}'`;
const barePwdBootstrap = `krx bootstrap --project $(pwd) --detail brief --json '${prompt}'`;

test('a verified bootstrap with the exact prompt positional and nested route is accepted', () => {
  const trace = [entry(literalBootstrap, nestedBootstrapOutput())];
  const evidence = observeReasoningRouteEvidence(trace, prompt, repo);
  assert.equal(evidence.routeSource, 'bootstrap-nested');
  assert.equal(evidence.routeIndex, 0);
  assert.equal(evidence.routeCommandSucceeded, true);
  assert.equal(evidence.routeRawQueryMatched, true);
  assert.deepEqual(evidence.modes, modes);
  assert.ok(evidence.routeReport);
  assert.equal(reasoningBootstrapIndex(trace, repo), 0);
});

test('the nested route without rawQuery still binds the exact bootstrap prompt', () => {
  const output = JSON.stringify({
    version: 4,
    route: { status: 'matched', reasoningModes: modes },
  });
  const evidence = observeReasoningRouteEvidence([entry(literalBootstrap, output)], prompt, repo);
  assert.equal(evidence.routeSource, 'bootstrap-nested');
  assert.equal(evidence.routeRawQueryMatched, true);
  assert.equal(evidence.routeCommandSucceeded, true);
});

test('a nested rawQuery that disagrees with the prompt fails closed', () => {
  const evidence = observeReasoningRouteEvidence(
    [entry(literalBootstrap, nestedBootstrapOutput({ rawQuery: ['another query'] }))],
    prompt,
    repo,
  );
  assert.equal(evidence.routeRawQueryMatched, false);
});

test('a bootstrap positional that is not the exact prompt never establishes the nested route', () => {
  const command = `krx bootstrap --project ${repo} --detail brief --json 'a different query'`;
  const evidence = observeReasoningRouteEvidence(
    [entry(command, nestedBootstrapOutput())],
    prompt,
    repo,
  );
  assert.equal(evidence.routeSource, 'none');
  assert.equal(evidence.routeCommandSucceeded, false);
  assert.equal(evidence.routeRawQueryMatched, false);
});

test('a standalone route candidate still wins over the nested route', () => {
  const standalone = `krx route --json '${prompt}'`;
  const standaloneReport = JSON.stringify({ reasoningModes: modes, rawQuery: [prompt] });
  const trace = [
    entry(literalBootstrap, nestedBootstrapOutput()),
    entry(standalone, standaloneReport),
  ];
  const evidence = observeReasoningRouteEvidence(trace, prompt, repo);
  assert.equal(evidence.routeSource, 'standalone');
  assert.equal(evidence.routeIndex, 1);
  assert.equal(evidence.routeCommandSucceeded, true);
});

test('$(pwd) normalizes only with independent cwd proof equal to the fixture repo', () => {
  const output = nestedBootstrapOutput();
  const withProof = observeReasoningRouteEvidence(
    [entry(pwdBootstrap, output, 0, repo)],
    prompt,
    repo,
  );
  assert.equal(withProof.routeSource, 'bootstrap-nested');
  assert.equal(withProof.routeCommandSucceeded, true);
  assert.equal(reasoningBootstrapIndex([entry(pwdBootstrap, output, 0, repo)], repo), 0);

  const bare = observeReasoningRouteEvidence(
    [entry(barePwdBootstrap, output, 0, repo)],
    prompt,
    repo,
  );
  assert.equal(bare.routeCommandSucceeded, true);

  // No cwd proof: fail closed.
  const noProof = observeReasoningRouteEvidence([entry(pwdBootstrap, output)], prompt, repo);
  assert.equal(noProof.routeSource, 'none');
  assert.equal(noProof.routeCommandSucceeded, false);
  assert.equal(reasoningBootstrapIndex([entry(pwdBootstrap, output)], repo), -1);

  // Conflicting cwd proof: fail closed.
  const wrongCwd = observeReasoningRouteEvidence(
    [entry(pwdBootstrap, output, 0, '/tmp/elsewhere/repo')],
    prompt,
    repo,
  );
  assert.equal(wrongCwd.routeCommandSucceeded, false);
});

test('every other expansion form stays fail-closed even with cwd proof', () => {
  const output = nestedBootstrapOutput();
  for (const command of [
    `krx bootstrap --project "$(pwd)/sub" --detail brief --json '${prompt}'`,
    `krx bootstrap --project "$(cat path.txt)" --detail brief --json '${prompt}'`,
    `krx bootstrap --project "$PWD" --detail brief --json '${prompt}'`,
    `krx bootstrap --project ${repo} --detail brief --json "$(cat query.txt)"`,
    `krx bootstrap --project "$(pwd)" --detail brief --json '${prompt}' && echo done`,
  ]) {
    const evidence = observeReasoningRouteEvidence([entry(command, output, 0, repo)], prompt, repo);
    assert.equal(evidence.routeCommandSucceeded, false, command);
    assert.equal(reasoningBootstrapIndex([entry(command, output, 0, repo)], repo), -1, command);
  }
});

test('the scorer derives the same nested-route evidence without a known repo', () => {
  // No section read: the repo is unknown; an absolute --project ending in /repo
  // or a host-reported cwd ending in /repo still binds, exactly like the
  // historical bootstrap derivation.
  const trace = [entry(literalBootstrap, nestedBootstrapOutput())];
  const evidence = observeReasoningRouteEvidence(trace, prompt, null);
  assert.equal(evidence.routeSource, 'bootstrap-nested');
  assert.equal(evidence.routeCommandSucceeded, true);
  const pwdTrace = [entry(pwdBootstrap, nestedBootstrapOutput(), 0, repo)];
  assert.equal(observeReasoningRouteEvidence(pwdTrace, prompt, null).routeCommandSucceeded, true);
  assert.equal(
    observeReasoningRouteEvidence([entry(pwdBootstrap, nestedBootstrapOutput())], prompt, null)
      .routeCommandSucceeded,
    false,
  );
});

test('the nested route extractor survives bounded/truncated bootstrap output', () => {
  const full = nestedBootstrapOutput();
  const routeJson = JSON.stringify({
    status: 'matched',
    reasoningModes: modes,
    rawQuery: [prompt],
  });
  assert.deepEqual(extractNestedRouteReport(full), JSON.parse(routeJson));
  // Truncated tail after the complete nested object still extracts.
  assert.deepEqual(
    extractNestedRouteReport(`${full.slice(0, full.indexOf('projectSummary'))}"x":`),
    JSON.parse(routeJson),
  );
  // A truncated nested object never parses.
  const cut = full.slice(0, full.indexOf('reasoningModes') + 5);
  assert.equal(extractNestedRouteReport(cut), null);
  // Noise around a preserved window extracts the first complete object.
  const windowed = `head bytes\n[…]\n"route": ${routeJson}\n[…]\ntail`;
  assert.deepEqual(extractNestedRouteReport(windowed), JSON.parse(routeJson));
  assert.equal(extractNestedRouteReport('no route here'), null);
  assert.equal(extractNestedRouteReport('"route": [1,2]'), null);
});

test('the candidate parser keeps the strict bare identity and marks the pwd form', () => {
  const parsed = parseReasoningCandidateCommand(pwdBootstrap);
  assert.ok(parsed);
  assert.equal(parsed.subcommand, 'bootstrap');
  assert.equal(parsed.projectIsPwd, true);
  const literal = parseReasoningCandidateCommand(literalBootstrap);
  assert.ok(literal);
  assert.equal(literal.projectIsPwd, false);
  for (const command of [
    `echo krx bootstrap --project ${repo} --json '${prompt}'`,
    `node /ambient/krx.mjs bootstrap --project ${repo} --json '${prompt}'`,
    `fake bootstrap --project ${repo} --json '${prompt}'`,
  ]) {
    assert.equal(parseReasoningCandidateCommand(command), null, command);
  }
});
