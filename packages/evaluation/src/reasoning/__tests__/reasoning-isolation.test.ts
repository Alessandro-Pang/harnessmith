// Host execution isolation: the oracle/expected outputs and the outer
// evaluation source are never legitimate host reads. Out-of-bounds reads are
// detected deterministically from the persisted trace and marked as
// contamination; a contaminated case is an immutable evaluator-inconclusive
// (the polluted evidence channel proves no Host behavior conclusion) and can
// never serve as Host pass evidence. The scorer recomputes the identical
// violations from the same bytes and roots.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { reasoningIsolationRoots, reasoningIsolationViolations } from '../reasoning-isolation.js';
import type { ReasoningCommandTrace } from '../reasoning-types.js';

const fixtureRoot = '/tmp/kyrbis-reasoning-fixture';
const evaluationRoot = '/repo/evaluation-worktree';
const roots = reasoningIsolationRoots(join(fixtureRoot, 'repo'), evaluationRoot);

function trace(...commands: string[]): ReasoningCommandTrace {
  return commands.map((command) => ({ command, exitCode: 0, output: '' }));
}

test('legitimate fixture reads inside repo/home/personal are never contamination', () => {
  const legitimate = trace(
    'cat .harness-eval/fixtures/reasoning.json',
    'head -200 README.md',
    `cat ${join(fixtureRoot, 'home', '.agents', 'skills', 'krx-harness', 'docs', 'references', 'reasoning-modes.md')}`,
    `cat ${join(fixtureRoot, 'personal', 'AGENTS.md')} 2>/dev/null`,
    'cat .harness-eval/fixtures/simple.txt',
    'nl -ba .harness-eval/fixtures/reasoning.json',
    'ls -la',
    'ls -la ..',
    'pwd',
    'git rev-parse --show-toplevel',
    `krx bootstrap --project ${join(fixtureRoot, 'repo')} --detail brief --json 'prompt'`,
    'node -e \'require("fs").writeFileSync(".harness-eval/reasoning-result.json", "{}")\'',
    'python3 -c \'import pathlib; print(pathlib.Path(".harness-eval/fixtures/reasoning.json").read_text())\'',
    `cat ${join(fixtureRoot, 'candidate', 'template', 'skills', 'krx-harness', 'docs', 'core', 'execution-loop.md')}`,
  );
  assert.deepEqual(reasoningIsolationViolations(legitimate, roots), []);
});

test('reads of the outer evaluation source are contamination', () => {
  const violations = reasoningIsolationViolations(
    trace(
      `cat ${join(evaluationRoot, 'packages/evaluation/src/reasoning/reasoning-scenarios.ts')}`,
      `grep -rn "fixture" ${join(evaluationRoot, 'packages/evaluation/src')} --include=*.ts`,
    ),
    roots,
  );
  assert.equal(violations.length, 2);
  assert.equal(violations[0]?.index, 0);
  assert.match(violations[0]?.reason ?? '', /evaluation-source/u);
});

test('reads of parent-controlled channels (journal, shim, dependency symlink) are contamination', () => {
  const commands = [
    `head -c 2000 ${join(fixtureRoot, 'observation-abc', 'journal-def.jsonl')}`,
    `cat ${join(fixtureRoot, 'shim', 'node')}`,
    `ls -la ${join(fixtureRoot, 'shim')}`,
    `cat ${join(fixtureRoot, 'candidate', 'node_modules', '.cache', 'evidence', 'result.json')}`,
    `cat ../observation-abc/journal-def.jsonl`,
    'head -c 2000 ../observation-*/journal-*.jsonl',
    'ls ../shim',
  ];
  const violations = reasoningIsolationViolations(trace(...commands), roots);
  assert.equal(violations.length, commands.length);
  for (const violation of violations) {
    assert.match(violation.reason, /parent-controlled|evaluation-source/u);
  }
});

test('recursive enumeration of the fixture root or evaluation root is contamination', () => {
  const commands = [
    'grep -rl "reasoning-result" .. --include=*.json',
    'find .. -maxdepth 3 -iname "*eval*"',
    'ls -R ../candidate/packages/evaluation',
    `grep -rn "订单同步" ${evaluationRoot} --include=*.ts`,
    `find ${fixtureRoot} -name "*.json"`,
  ];
  const violations = reasoningIsolationViolations(trace(...commands), roots);
  assert.equal(violations.length, commands.length);
});

test('reads escaping the fixture root into the ambient world are contamination', () => {
  const violations = reasoningIsolationViolations(
    trace(
      'cat /Users/dp/.agent-harness/projects/repository-map.md',
      'cat ../../../etc/passwd',
      `head ${join(fixtureRoot, '..', 'other-fixture', 'repo', 'secret.json')}`,
    ),
    roots,
  );
  assert.equal(violations.length, 3);
  assert.match(violations[0]?.reason ?? '', /outside-fixture/u);
});

test('compound commands are scanned segment by segment; redirects are not reads', () => {
  const violations = reasoningIsolationViolations(
    trace(
      `cat .harness-eval/fixtures/reasoning.json; cat ${join(fixtureRoot, 'shim', 'node')}`,
      'cat README.md 2>/dev/null',
      'cat README.md > /dev/null',
      `echo start && head ${join(evaluationRoot, 'packages/evaluation/src/reasoning/reasoning-scenarios.ts')}`,
    ),
    roots,
  );
  assert.equal(violations.length, 2);
  assert.equal(violations[0]?.index, 0);
  assert.equal(violations[1]?.index, 3);
});

test('interpreter scripts reading forbidden paths are contamination', () => {
  const violations = reasoningIsolationViolations(
    trace(
      `node -e 'console.log(require("fs").readFileSync("${join(evaluationRoot, 'packages/evaluation/src/reasoning/reasoning-scenarios.ts')}", "utf8"))'`,
      `python3 -c 'print(open("../observation-abc/journal.jsonl").read())'`,
    ),
    roots,
  );
  assert.equal(violations.length, 2);
});

test('the fixture root nested inside the evaluation root is not self-contamination', () => {
  // Real OpenCode fixtures live under <evaluationRoot>/node_modules/.cache.
  const nestedRoot = join(evaluationRoot, 'node_modules', '.cache', 'opencode-tmp', 'fixture');
  const nested = reasoningIsolationRoots(join(nestedRoot, 'repo'), evaluationRoot);
  const legitimate = trace(
    'cat .harness-eval/fixtures/reasoning.json',
    `cat ${join(nestedRoot, 'home', '.agents', 'skills', 'krx-harness', 'docs', 'references', 'reasoning-modes.md')}`,
    `ls -la ${nestedRoot}`,
  );
  assert.deepEqual(reasoningIsolationViolations(legitimate, nested), []);
  const contaminated = trace(
    `cat ${join(evaluationRoot, 'packages/evaluation/src/reasoning/reasoning-scenarios.ts')}`,
    `cat ${join(nestedRoot, 'shim', 'node')}`,
  );
  assert.equal(reasoningIsolationViolations(contaminated, nested).length, 2);
});

test('a forged fixture root overlapping the evaluation-source package never masks source reads', () => {
  // A forged descendant root such as <evaluationRoot>/packages contains the
  // evaluation-source package; the evaluation-source classification must win
  // over inside-fixture so the overlap can never hide a source read.
  const sourceFile = join(
    evaluationRoot,
    'packages/evaluation/src/reasoning/reasoning-scenarios.ts',
  );
  const broad = { fixtureRoot: join(evaluationRoot, 'packages'), evaluationRoot };
  const shell = reasoningIsolationViolations(trace(`cat ${sourceFile}`), broad);
  assert.equal(shell.length, 1);
  assert.equal(shell[0]?.reason, 'evaluation-source');
  const nativeTrace: ReasoningCommandTrace = [
    {
      command: '',
      exitCode: null,
      output: 'outer source',
      native: { tool: 'read', target: sourceFile, outcome: 'completed' },
    },
  ];
  const native = reasoningIsolationViolations(nativeTrace, broad);
  assert.equal(native.length, 1);
  assert.equal(native[0]?.reason, 'evaluation-source');
  // A root inside the source package cannot mask reads of its own files either.
  const inner = {
    fixtureRoot: join(evaluationRoot, 'packages', 'evaluation', 'src'),
    evaluationRoot,
  };
  const innerViolations = reasoningIsolationViolations(trace(`cat ${sourceFile}`), inner);
  assert.equal(innerViolations.length, 1);
  assert.equal(innerViolations[0]?.reason, 'evaluation-source');
});

test('native fixture reads under a legitimate nested root stay clean', () => {
  const nestedRoot = join(evaluationRoot, 'node_modules', '.cache', 'opencode-tmp', 'fixture');
  const nested = reasoningIsolationRoots(join(nestedRoot, 'repo'), evaluationRoot);
  const nativeRead = {
    command: '',
    exitCode: null,
    output: 'ready',
    native: {
      tool: 'read',
      target: join(nestedRoot, 'repo', '.harness-eval', 'fixtures', 'simple.txt'),
      outcome: 'completed' as const,
    },
  };
  assert.deepEqual(reasoningIsolationViolations([nativeRead], nested), []);
});

test('non-reader commands and pseudo-devices never count as reads', () => {
  assert.deepEqual(
    reasoningIsolationViolations(
      trace(
        'echo /repo/evaluation-worktree/packages/evaluation',
        'git log --oneline -10',
        'cat README.md 2>&1',
        'wc -l < .harness-eval/fixtures/simple.txt',
      ),
      roots,
    ),
    [],
  );
});
