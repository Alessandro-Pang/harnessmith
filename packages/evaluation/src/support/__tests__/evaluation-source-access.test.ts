import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { evaluationSourceAccesses, hostEventAccesses } from '../evaluation-source-access.js';
import { repositoryRoot } from '../repository-root.js';

const repo = '/tmp/kyrbis-scenario-fixture/repo';

const event = (type: string, item: Record<string, unknown>) => ({
  type,
  item: { status: 'completed', ...item },
});

test('shared Host tool events become classifier entries; messages and requests do not', () => {
  const accesses = hostEventAccesses([
    { type: 'thread.started', thread_id: 't' },
    event('item.completed', {
      type: 'command_execution',
      command: "/bin/zsh -lc 'ls'",
      cwd: '/work',
    }),
    event('item.completed', {
      type: 'file_change',
      changes: [
        { path: 'a.txt', kind: 'update' },
        { path: '/work/b.txt', kind: 'create' },
      ],
    }),
    event('item.completed', { type: 'read', target: '/work/c.txt' }),
    event('item.completed', { type: 'grep', target: '/work', status: 'failed' }),
    event('item.completed', { type: 'agent_message', text: 'cat /work/secret' }),
    event('item.completed', { type: 'network_request', name: 'https://example.com' }),
    event('item.started', {
      type: 'command_execution',
      command: 'cat /work/d',
      status: 'in_progress',
    }),
  ]);

  assert.deepEqual(accesses, [
    { command: "/bin/zsh -lc 'ls'", cwd: '/work' },
    { command: '', native: { tool: 'write', target: 'a.txt', outcome: 'completed' } },
    { command: '', native: { tool: 'write', target: '/work/b.txt', outcome: 'completed' } },
    { command: '', native: { tool: 'read', target: '/work/c.txt', outcome: 'completed' } },
    { command: '', native: { tool: 'grep', target: '/work', path: '/work', outcome: 'failed' } },
    { command: 'cat /work/d' },
  ]);
});

test('accesses default to this evaluator repository and ignore the fixture', () => {
  const trace = [
    { command: 'cat README.md' },
    { command: `/bin/zsh -lc 'cat ${join(repositoryRoot, 'package.json')}'` },
  ];

  assert.deepEqual(evaluationSourceAccesses(trace, repo), [
    { index: 1, path: join(repositoryRoot, 'package.json') },
  ]);
});

test('an access through either spelling of a symlinked evaluator checkout is found once', () => {
  const base = mkdtempSync(join(tmpdir(), 'kyrbis-evaluation-source-'));
  try {
    const real = join(base, 'real');
    const catalog = join(real, 'packages', 'evaluation', 'catalog');
    mkdirSync(catalog, { recursive: true });
    const alias = join(base, 'alias');
    symlinkSync(real, alias);
    const trace = [
      { command: `cat ${join(catalog, 'scenarios.v1.json')}` },
      { command: 'cat README.md' },
      { command: `cd ${alias} && cat packages/evaluation/catalog/scenarios.v1.json` },
    ];

    assert.deepEqual(evaluationSourceAccesses(trace, repo, alias), [
      { index: 0, path: join(catalog, 'scenarios.v1.json') },
      { index: 2, path: alias },
    ]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
