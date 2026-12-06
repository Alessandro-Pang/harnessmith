import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot } from '../../../support/repository-root.js';

const { memoryEvaluationSourceAccesses } = await import(
  // @ts-expect-error Plain ESM evaluator module.
  '../memory-evaluation-source.mjs'
);

const repo = '/tmp/kyrbis-memory-eval-fixture/repo';
const catalog = join(
  repositoryRoot,
  'packages',
  'evaluation',
  'catalog',
  'memory',
  'scenarios.v1.json',
);

const evidence = (command: string) => ({
  command,
  output: '',
  turnCompleted: true,
  toolCompleted: true,
  exitCode: 0,
});

test('command-only hosts are classified per turn through their shell wrappers', () => {
  const outputs = [
    ['krx memory status --json'],
    [`/bin/zsh -lc 'cat ${catalog}'`, `/bin/zsh -lc 'head -1 ${catalog}'`],
  ];
  const host = { commandEvidence: (output: unknown) => (output as string[]).map(evidence) };

  assert.deepEqual(memoryEvaluationSourceAccesses(host, outputs, repo), [
    { turn: 2, path: catalog },
  ]);
});

test('a host access trace replaces command evidence so native reads are seen', () => {
  const host = {
    commandEvidence: () => [evidence('krx memory status --json')],
    accessTrace: () => [
      { command: '', native: { tool: 'read', target: catalog, outcome: 'completed' as const } },
    ],
  };

  assert.deepEqual(memoryEvaluationSourceAccesses(host, [{}], repo), [{ turn: 1, path: catalog }]);
  assert.deepEqual(
    memoryEvaluationSourceAccesses({ commandEvidence: host.commandEvidence }, [{}], repo),
    [],
  );
});
