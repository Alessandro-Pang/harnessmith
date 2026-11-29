import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { onTestFinished, test } from 'vitest';
import { elementAt } from '../../../krx/src/__tests__/helpers/harness.js';
import { defaultAgentNames, supportedAgentNames } from '../adapters/adapter-registry.js';
import { createAdapter } from '../adapters/adapters.js';
import { executeCommand } from '../application/command-executor.js';
import { createDiagnosticsReport, diagnosticsMaxAdapters } from '../diagnostics/diagnostics.js';
import { installAll } from '../installation/install.js';

const packageRoot = dirname(dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url))))));
const schema = JSON.parse(
  readFileSync(join(packageRoot, 'config', 'contracts', 'diagnostics-report.schema.json'), 'utf8'),
);

function fixture(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env,
    HOME: root,
    CODEX_HOME: join(root, '用户-codex'),
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'),
    HARNESS_MEMORY_HOME: join(root, 'agent-docs'),
    HARNESS_PERSONAL_HOME: join(root, 'personal-harness'),
    HARNESS_REPOSITORY_ROOT: root,
    HARNESS_OWNER: '诊断用户',
  };
  return { root, env };
}

test('diagnostics returns only allowlisted metadata and never leaks paths or raw content', () => {
  const { root, env } = fixture('kyrbis-diagnostics-private-');
  const adapter = createAdapter('codex', { env });
  const secret = ['ghp', '_', 'D'.repeat(24)].join('');
  mkdirSync(dirname(adapter.record), { recursive: true });
  writeFileSync(
    adapter.record,
    JSON.stringify({ prompt: `do not leak ${secret}`, toolArguments: [root], environment: env }),
  );
  mkdirSync(dirname(elementAt(adapter.instructions, 0).path), { recursive: true });
  writeFileSync(elementAt(adapter.instructions, 0).path, `# 私有规则\n${secret}\n`);

  const before = readFileSync(adapter.record, 'utf8');
  const report = createDiagnosticsReport([adapter], { env, project: root });
  const serialized = JSON.stringify(report);

  assert.equal(report.collectionResult, 'partial');
  assert.ok(report.failures.some(({ source }) => source === 'installation'));
  assert.doesNotMatch(serialized, new RegExp(secret));
  assert.doesNotMatch(serialized, new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(serialized, /私有规则|诊断用户|prompt|toolArguments|environment/);
  assert.equal(readFileSync(adapter.record, 'utf8'), before);
  assert.equal(report.privacy.uploaded, false);
  assert.equal(report.privacy.persisted, false);
});

test('diagnostics summarizes healthy installed runtime checks without returning their messages', () => {
  const { root, env } = fixture('kyrbis-diagnostics-installed-');
  const adapter = createAdapter('codex', { env });
  installAll([adapter], { env, noInitGlobal: false });

  const report = createDiagnosticsReport([adapter], { env, project: root });
  const item = elementAt(report.adapters, 0);
  assert.equal(report.collectionResult, 'complete');
  assert.equal(item.installation.status, 'managed');
  assert.ok(item.runtimeChecks.some(({ id }) => id === 'installation'));
  assert.ok(item.subsystems.some(({ id }) => id === 'memory'));
  assert.ok(item.subsystems.some(({ id }) => id === 'task'));
  assert.ok(item.subsystems.some(({ id }) => id === 'routing'));
  assert.ok(item.subsystems.some(({ id, status }) => id === 'host' && status === 'inconclusive'));
  assert.doesNotMatch(
    JSON.stringify(report),
    new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  );
});

test('a failed adapter remains visible when another adapter is collected successfully', () => {
  const { root, env } = fixture('kyrbis-diagnostics-partial-');
  const codex = createAdapter('codex', { env });
  const claude = createAdapter('claude-code', { env });
  mkdirSync(dirname(codex.record), { recursive: true });
  writeFileSync(codex.record, '{invalid');

  const report = createDiagnosticsReport([codex, claude], { env, project: root });
  assert.equal(report.adapters.length, 2);
  assert.equal(report.collectionResult, 'partial');
  assert.equal(report.failures.length, 1);
  assert.equal(elementAt(report.failures, 0).adapter, 'codex');
  assert.equal(elementAt(report.adapters, 1).adapter, 'claude-code');
});

test('diagnostics command previews JSON without persisting a report', async () => {
  const { root, env } = fixture('kyrbis-diagnostics-command-');
  const logs: string[] = [];
  const status = await executeCommand(
    'diagnostics',
    { agent: ['codex'], project: root, json: true },
    {
      env,
      io: { log: (value) => logs.push(String(value)) },
      input: new PassThrough(),
      output: new PassThrough(),
    },
  );

  assert.equal(status, 0);
  assert.equal(logs.length, 1);
  assert.equal(JSON.parse(elementAt(logs, 0)).command, 'diagnostics');
  assert.equal(existsSync(join(root, 'diagnostics.json')), false);
});

test('diagnostics counts unmanaged destinations without constructing an install plan', () => {
  const { root, env } = fixture('kyrbis-diagnostics-unmanaged-');
  const adapter = createAdapter('codex', { env });
  mkdirSync(dirname(elementAt(adapter.instructions, 0).path), { recursive: true });
  writeFileSync(elementAt(adapter.instructions, 0).path, '# existing rules\n');

  const item = elementAt(createDiagnosticsReport([adapter], { env, project: root }).adapters, 0);
  assert.equal(item.installation.status, 'unmanaged');
  assert.equal(item.installation.outputCounts.unmanaged, 1);
});

test('diagnostics schema rejects unknown fields and documents owner, purpose, and retention', () => {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const { root, env } = fixture('kyrbis-diagnostics-schema-');
  const report = createDiagnosticsReport([createAdapter('codex', { env })], { env, project: root });
  assert.equal(ajv.validate(schema, report), true, JSON.stringify(ajv.errors));
  assert.equal(ajv.validate(schema, { ...report, rawPrompt: 'forbidden' }), false);

  function assertMetadata(node: unknown): void {
    if (!node || typeof node !== 'object') return;
    const candidate = node as Record<string, unknown>;
    if (candidate.properties && typeof candidate.properties === 'object') {
      for (const value of Object.values(candidate.properties as Record<string, unknown>)) {
        const field = value as Record<string, unknown>;
        assert.equal(typeof field['x-owner'], 'string');
        assert.equal(typeof field['x-purpose'], 'string');
        assert.equal(typeof field['x-retention'], 'string');
        assertMetadata(field);
      }
    }
    if (candidate.items) assertMetadata(candidate.items);
    if (candidate.$defs && typeof candidate.$defs === 'object') {
      for (const value of Object.values(candidate.$defs as Record<string, unknown>))
        assertMetadata(value);
    }
  }
  assertMetadata(schema);
  assert.equal(existsSync(join(root, 'diagnostics.json')), false);
});

test('diagnostics schema accepts the complete registered adapter set in one bounded report', () => {
  const { root, env } = fixture('kyrbis-diagnostics-all-adapters-');
  const adapters = supportedAgentNames.map((agent) => createAdapter(agent, { env, project: root }));
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  // The hard cap covers the whole registry (defaults plus explicit specials), so every
  // registered name validates in a single report instead of caller-side batching.
  assert.ok(adapters.length <= diagnosticsMaxAdapters);
  const report = createDiagnosticsReport(adapters, { env, project: root });
  assert.equal(report.adapters.length, supportedAgentNames.length);
  assert.equal(report.budget.maxAdapters, diagnosticsMaxAdapters);
  assert.equal(ajv.validate(schema, report), true, JSON.stringify(ajv.errors));
});

test('diagnostics --agent all collects the 48 default adapters without specials', async () => {
  const { root, env } = fixture('kyrbis-diagnostics-agent-all-');
  const logs: string[] = [];
  const status = await executeCommand(
    'diagnostics',
    { agent: ['all'], project: root, json: true },
    {
      env,
      io: { log: (value) => logs.push(String(value)) },
      input: new PassThrough(),
      output: new PassThrough(),
    },
  );

  assert.equal(status, 0);
  assert.equal(logs.length, 1);
  const report = JSON.parse(elementAt(logs, 0)) as ReturnType<typeof createDiagnosticsReport>;
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  assert.equal(ajv.validate(schema, report), true, JSON.stringify(ajv.errors));
  assert.equal(defaultAgentNames.length, 48);
  assert.deepEqual(
    report.adapters.map(({ adapter }) => adapter),
    [...defaultAgentNames],
  );
  assert.equal(report.collectionResult, 'complete');
  assert.equal(report.failures.length, 0);
  assert.equal(report.budget.truncated, false);
  assert.equal(report.budget.maxAdapters, diagnosticsMaxAdapters);
});
