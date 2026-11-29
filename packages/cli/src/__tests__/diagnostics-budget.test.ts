import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { onTestFinished, test, vi } from 'vitest';
import { elementAt } from '../../../krx/src/__tests__/helpers/harness.js';
import { type AgentName, supportedAgentNames } from '../adapters/adapter-registry.js';
import { createAdapter } from '../adapters/adapters.js';
import {
  createDiagnosticsReport,
  diagnosticsMaxAdapters,
  diagnosticsMaxFailures,
} from '../diagnostics/diagnostics.js';
import type { DiagnosticCommandResult } from '../diagnostics/diagnostics-process.js';
import { installAll } from '../installation/install.js';
import { KyrbisError } from '../shared/errors.js';

const probe = vi.hoisted(() => ({ memoryRoot: '' }));

// Force every runtime probe except project status to be inconclusive, so each managed
// adapter contributes health + task + routing failures (3 x 8 = 24 > schema cap 20).
vi.mock('../diagnostics/diagnostics-process.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../diagnostics/diagnostics-process.js')>();
  return {
    ...actual,
    runDiagnosticJson: (args: string[]): DiagnosticCommandResult =>
      args[0] === 'project'
        ? {
            status: 'collected',
            reasonCode: 'COMMAND_COMPLETED',
            digest: null,
            value: { memoryRoot: probe.memoryRoot },
            truncated: false,
          }
        : {
            status: 'inconclusive',
            reasonCode: 'COMMAND_OUTPUT_UNAVAILABLE',
            digest: null,
            value: null,
            truncated: false,
          },
  };
});

const packageRoot = dirname(dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url))))));
const schema = JSON.parse(
  readFileSync(join(packageRoot, 'config', 'contracts', 'diagnostics-report.schema.json'), 'utf8'),
);

function fixture(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  const env = {
    ...process.env,
    HOME: root,
    CODEX_HOME: join(root, 'codex-home'),
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'),
    OPENCODE_CONFIG_DIR: join(root, 'opencode-home'),
    KIMI_CODE_HOME: join(root, 'kimi-home'),
    DSH_HOME: join(root, 'dsh-home'),
    PI_CODING_AGENT_DIR: join(root, 'pi-home'),
    HARNESS_MEMORY_HOME: join(root, 'agent-docs'),
    HARNESS_PERSONAL_HOME: join(root, 'personal-harness'),
    HARNESS_REPOSITORY_ROOT: root,
    HARNESS_OWNER: 'diagnostics-budget-test',
  };
  return { root, project, env };
}

function installedAdapters(env: NodeJS.ProcessEnv, project: string, count: number) {
  const adapters = supportedAgentNames
    .slice(0, count)
    .map((agent) => createAdapter(agent, { env, project }));
  installAll(adapters, { env, noInitGlobal: true });
  return adapters;
}

test('diagnostics fails closed when more adapters than the schema budget are requested', () => {
  const { root, env } = fixture('kyrbis-diagnostics-overflow-');
  // The registered set fits under the hard cap; repeat names to probe the limit itself.
  const overflowNames: AgentName[] = Array.from(
    { length: diagnosticsMaxAdapters + 1 },
    (_, index) => elementAt(supportedAgentNames, index % supportedAgentNames.length),
  );
  const adapters = overflowNames.map((agent) => createAdapter(agent, { env, project: root }));
  assert.equal(adapters.length, diagnosticsMaxAdapters + 1);
  assert.throws(
    () => createDiagnosticsReport(adapters, { env, project: root }),
    (error: unknown) =>
      error instanceof KyrbisError &&
      error.code === 'CLI_USAGE' &&
      error.exitCode === 2 &&
      new RegExp(`at most ${diagnosticsMaxAdapters} adapters`).test(error.message),
  );
});

test('eight fully failing adapters stay within the schema and report explicit truncation', () => {
  const { root, project, env } = fixture('kyrbis-diagnostics-all-fail-');
  probe.memoryRoot = join(root, 'agent-docs');
  mkdirSync(probe.memoryRoot, { recursive: true });
  // 8 managed adapters x 3 failing probes = 24 failures, above the schema cap of 20.
  const adapters = installedAdapters(env, project, 8);

  const report = createDiagnosticsReport(adapters, { env, project });
  const ajv = new Ajv2020({ allErrors: true, strict: false });

  assert.equal(report.adapters.length, 8);
  assert.equal(report.collectionResult, 'partial');
  assert.equal(report.budget.truncated, true);
  assert.equal(report.failures.length, diagnosticsMaxFailures);
  assert.ok(
    report.adapters.every(({ installation }) => installation.status === 'managed'),
    JSON.stringify(report.adapters.map(({ installation }) => installation)),
  );
  assert.ok(report.failures.every(({ result }) => result === 'inconclusive'));
  assert.equal(ajv.validate(schema, report), true, JSON.stringify(ajv.errors));
});

test('failure counts under the cap are reported without a truncation flag', () => {
  const { root, project, env } = fixture('kyrbis-diagnostics-under-cap-');
  probe.memoryRoot = join(root, 'agent-docs');
  mkdirSync(probe.memoryRoot, { recursive: true });
  const adapters = installedAdapters(env, project, 6);

  const report = createDiagnosticsReport(adapters, { env, project });
  const ajv = new Ajv2020({ allErrors: true, strict: false });

  assert.equal(report.failures.length, 18);
  assert.ok(report.failures.length <= diagnosticsMaxFailures);
  assert.equal(report.budget.truncated, false);
  assert.equal(report.collectionResult, 'partial');
  assert.equal(ajv.validate(schema, report), true, JSON.stringify(ajv.errors));
});
