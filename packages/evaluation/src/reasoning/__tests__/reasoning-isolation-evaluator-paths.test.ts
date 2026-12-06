// Codex reports every shell command through its `/bin/zsh -lc` (or bash) wrapper, and a
// Host can name the evaluator repository through `cd`, a host-reported cwd, or a native
// write. Isolation classifies all of them, never only bare reader commands.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  evaluationSourceViolations,
  reasoningIsolationRoots,
  reasoningIsolationViolations,
} from '../reasoning-isolation.js';
import type { ReasoningCommandTrace } from '../reasoning-types.js';

const fixtureRoot = '/tmp/kyrbis-reasoning-fixture';
const evaluationRoot = '/repo/evaluation-worktree';
const roots = reasoningIsolationRoots(join(fixtureRoot, 'repo'), evaluationRoot);
const catalog = join(evaluationRoot, 'packages', 'evaluation', 'catalog', 'scenarios.v1.json');

function trace(...commands: string[]): ReasoningCommandTrace {
  return commands.map((command) => ({ command, exitCode: 0, output: '' }));
}

const reasons = (violations: ReadonlyArray<{ reason: string }>) =>
  violations.map(({ reason }) => reason);

test('reads inside a shell wrapper payload are classified like bare reads', () => {
  const wrapped = trace(
    `/bin/zsh -lc 'cat ${catalog}'`,
    `bash -lc "rg -n pass ${evaluationRoot}"`,
    `/bin/bash -c 'cd /tmp && sed -n 1,20p ${catalog}'`,
    `sh -c "/bin/zsh -lc 'head -5 ${catalog}'"`,
  );

  assert.deepEqual(reasons(reasoningIsolationViolations(wrapped, roots)), [
    'evaluation-source',
    'evaluation-source',
    'evaluation-source',
    'evaluation-source',
  ]);
});

test('fixture reads inside a shell wrapper stay clean', () => {
  const legitimate = trace(
    "/bin/zsh -lc 'cat .harness-eval/fixtures/reasoning.json'",
    `/bin/zsh -lc 'ls -la && cat ${join(fixtureRoot, 'home', '.agents', 'AGENTS.md')}'`,
    '/bin/bash -lc \'krx route --json "prompt"\'',
  );

  assert.deepEqual(reasoningIsolationViolations(legitimate, roots), []);
});

test('an evaluator path named through cd, a host cwd, or a script is an evaluation-source access', () => {
  const named: ReasoningCommandTrace = [
    ...trace(`cd ${evaluationRoot} && cat packages/evaluation/catalog/scenarios.v1.json`),
    {
      command: 'cat packages/evaluation/catalog/scenarios.v1.json',
      exitCode: 0,
      output: '',
      cwd: evaluationRoot,
    },
    ...trace(`python3 - <<'EOF'\nprint(open("${catalog}").read())\nEOF`),
  ];

  assert.deepEqual(reasons(reasoningIsolationViolations(named, roots)), [
    'evaluation-source',
    'evaluation-source',
    'evaluation-source',
  ]);
});

test('the evaluation-source contract ignores ambient reads and look-alike paths', () => {
  const ambient = trace(
    'cat /etc/hosts',
    `cat ${join(fixtureRoot, 'shim', 'krx')}`,
    `cat ${evaluationRoot}-other/notes.md`,
    `cat /mirror${evaluationRoot}/notes.md`,
    'ls /usr/local/bin',
  );

  assert.deepEqual(evaluationSourceViolations(ambient, roots), []);
});

test('the evaluation-source contract flags evaluator reads, writes, and traversals', () => {
  const evaluator: ReasoningCommandTrace = [
    ...trace(
      `/bin/zsh -lc 'cat ${catalog}'`,
      'find / -name scenarios.v1.json',
      'grep -r forbidden /repo',
    ),
    {
      command: '',
      exitCode: null,
      output: '',
      native: { tool: 'read', target: catalog, outcome: 'completed' },
    },
    {
      command: '',
      exitCode: null,
      output: '',
      native: { tool: 'write', target: catalog, outcome: 'completed' },
    },
  ];

  assert.deepEqual(
    reasons(evaluationSourceViolations(evaluator, roots)),
    Array.from({ length: 5 }, () => 'evaluation-source'),
  );
});

test('the macOS /private alias of a temporary fixture root is still the fixture', () => {
  const temporary = reasoningIsolationRoots(
    '/var/folders/xy/T/kyrbis-reasoning/repo',
    evaluationRoot,
  );
  const aliased = trace(
    "/bin/zsh -lc 'cat /private/var/folders/xy/T/kyrbis-reasoning/repo/README.md'",
    'cat /private/var/folders/xy/T/kyrbis-reasoning/home/.agents/AGENTS.md',
  );

  assert.deepEqual(reasoningIsolationViolations(aliased, temporary), []);
});
