import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'vitest';
import { elementAt } from '../../../../krx/src/__tests__/helpers/harness.js';
import { defaultAgentNames } from '../../adapters/adapter-registry.js';
import { normalizeAgents } from '../../adapters/agent-selection.js';
import { createProgram, type KyrbisCommand } from '../../app/program.js';
import { collectAgents } from '../../shared/agents.js';
import type { CliOptions } from '../../shared/types.js';
import { executeCommand } from '../command-executor.js';

test('Commander supports repeatable and comma-separated agent values', async () => {
  let result: (CliOptions & { command: KyrbisCommand }) | undefined;
  const program = createProgram(async (command, options) => {
    result = { command, ...options };
  });
  await program.parseAsync(
    [
      '--agent',
      'codex,cursor',
      '-a',
      'claude-code,opencode,kimi-code-cli,deepseek,pi',
      '--project',
      '/tmp/project',
      '--dry-run',
    ],
    { from: 'user' },
  );
  assert.ok(result);
  assert.deepEqual(normalizeAgents(result.agent), [
    'codex',
    'cursor',
    'claude-code',
    'opencode',
    'kimi-code-cli',
    'deepseek',
    'pi',
  ]);
  assert.equal(result.project, '/tmp/project');
  assert.equal(result.dryRun, true);
});

test('normalizeAgents expands all to the default set and rejects unknown agents', () => {
  assert.deepEqual(normalizeAgents(['all']), [...defaultAgentNames]);
  assert.equal(defaultAgentNames.includes('claude-code'), false);
  assert.equal(defaultAgentNames.includes('cursor'), false);
  assert.deepEqual(normalizeAgents(['claude-code', 'cursor']), ['claude-code', 'cursor']);
  assert.throws(() => normalizeAgents(['not-an-agent']), /Unsupported agent/);
  for (const alias of ['claude', 'kimi', 'kimi-code', 'dsh', 'deepseek-harness', 'pi-agent']) {
    assert.throws(() => normalizeAgents([alias]), /Unsupported agent/);
  }
});

test('Commander supports lifecycle commands and safety flags', async () => {
  let result: (CliOptions & { command: KyrbisCommand }) | undefined;
  const program = createProgram(async (command, options) => {
    result = { command, ...options };
  });
  await program.parseAsync(['uninstall', '--agent', 'cursor', '--force'], { from: 'user' });
  assert.ok(result);
  assert.equal(result.command, 'uninstall');
  assert.equal(result.force, true);
});

test('Commander exposes explain mode only through status options', async () => {
  let result: (CliOptions & { command: KyrbisCommand }) | undefined;
  const program = createProgram(async (command, options) => {
    result = { command, ...options };
  });
  await program.parseAsync(['status', '--agent', 'codex', '--explain', '--json'], {
    from: 'user',
  });
  assert.ok(result);
  assert.equal(result.command, 'status');
  assert.equal(result.explain, true);
});

test('Commander exposes guided setup through the shared install options', async () => {
  let result: (CliOptions & { command: KyrbisCommand }) | undefined;
  const program = createProgram(async (command, options) => {
    result = { command, ...options };
  });
  await program.parseAsync(
    ['setup', '--agent', 'cursor', '--project', '/tmp/project', '--dry-run', '--json'],
    { from: 'user' },
  );
  assert.ok(result);
  assert.equal(result.command, 'setup');
  assert.deepEqual(result.agent, ['cursor']);
  assert.equal(result.project, '/tmp/project');
  assert.equal(result.dryRun, true);
  assert.equal(result.json, true);
});

test('Commander exposes proposal-bound adopt options', async () => {
  let result: (CliOptions & { command: KyrbisCommand }) | undefined;
  const program = createProgram(async (command, options) => {
    result = { command, ...options };
  });
  await program.parseAsync(
    ['adopt', '--agent', 'codex', '--proposal', 'sha256:abc', '--yes', '--json'],
    { from: 'user' },
  );
  assert.ok(result);
  assert.equal(result.command, 'adopt');
  assert.equal(result.proposal, 'sha256:abc');
  assert.equal(result.yes, true);
});

test('Commander exposes read-only diagnostics reports', async () => {
  let result: (CliOptions & { command: KyrbisCommand }) | undefined;
  const program = createProgram(async (command, options) => {
    result = { command, ...options };
  });
  await program.parseAsync(['diagnostics', '--agent', 'codex', '--json'], { from: 'user' });
  assert.ok(result);
  assert.equal(result.command, 'diagnostics');
  assert.equal(result.json, true);
});

test('Commander exposes proposal-bound config export and import', async () => {
  const calls: Array<CliOptions & { command: KyrbisCommand }> = [];
  const program = createProgram(async (command, options) => {
    calls.push({ command, ...options });
  });
  await program.parseAsync(['export', '--output', '/tmp/bundle.json', '--json'], {
    from: 'user',
  });
  await program.parseAsync(
    ['import', '--input', '/tmp/bundle.json', '--proposal', 'sha256:abc', '--yes', '--json'],
    { from: 'user' },
  );
  assert.equal(elementAt(calls, 0).command, 'export');
  assert.equal(elementAt(calls, 0).output, '/tmp/bundle.json');
  assert.equal(elementAt(calls, 1).command, 'import');
  assert.equal(elementAt(calls, 1).input, '/tmp/bundle.json');
  assert.equal(elementAt(calls, 1).proposal, 'sha256:abc');
});

test('Commander exposes adapter capabilities as a read-only command', async () => {
  let result: (CliOptions & { command: KyrbisCommand }) | undefined;
  const program = createProgram(async (command, options) => {
    result = { command, ...options };
  });
  await program.parseAsync(['capabilities', '--agent', 'codex,cursor', '--json'], {
    from: 'user',
  });
  assert.ok(result);
  assert.equal(result.command, 'capabilities');
  assert.deepEqual(result.agent, ['codex', 'cursor']);
  assert.equal(result.json, true);
});

test('capabilities reports every adapter without resolving installation paths', async () => {
  const logs: string[] = [];
  const status = await executeCommand(
    'capabilities' as KyrbisCommand,
    { agent: [], project: '/path/that/does/not/exist', json: true },
    {
      env: {},
      io: { log: (value) => logs.push(String(value)) },
      input: new PassThrough(),
      output: new PassThrough(),
    },
  );
  assert.equal(status, 0);
  const report = JSON.parse(elementAt(logs, 0));
  assert.equal(report.version, 1);
  assert.deepEqual(
    report.adapters.map(({ agent }: { agent: string }) => agent),
    [...defaultAgentNames],
  );
  assert.equal(report.adapters[0].capabilities.enforcement.permissions, 'host-owned');
});

test('collectAgents accumulates repeated values', () => {
  assert.deepEqual(collectAgents('cursor,claude-code', ['codex']), [
    'codex',
    'cursor',
    'claude-code',
  ]);
});
