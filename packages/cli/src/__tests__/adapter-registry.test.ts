import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onTestFinished, test } from 'vitest';
import { checkEvalRunSchemaAdapterEnum } from '../../../../packages/evaluation/src/contracts/eval-run-schema.js';
import {
  type AgentName,
  adapterRegistry,
  defaultAgentNames,
  evalAdapterEnum,
  getAdapterDefinition,
  supportedAgentNames,
} from '../adapters/adapter-registry.js';
import { adapterCapabilities, createAdapter } from '../adapters/adapters.js';
import { normalizeAgents, supportedAgents } from '../adapters/agent-selection.js';
import { instructionFormats, instructionRenderer } from '../adapters/instruction-formats.js';
import { KyrbisError } from '../shared/errors.js';

const repositoryRoot = dirname(dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url))))));

interface ClassificationEntry {
  id: string;
  label: string;
  eligible: boolean;
  default: boolean;
  skillsAgentId?: string;
}

function readClassification(): {
  entries: ClassificationEntry[];
  extensions: ClassificationEntry[];
} {
  return JSON.parse(
    readFileSync(
      join(
        repositoryRoot,
        'packages/evaluation/catalog/hosts/host-registry-classification.v1.json',
      ),
      'utf8',
    ),
  ) as { entries: ClassificationEntry[]; extensions: ClassificationEntry[] };
}

test('adapter registry is the single host inventory for CLI selection', () => {
  assert.deepEqual(
    supportedAgentNames,
    adapterRegistry.map(({ name }) => name),
  );
  assert.deepEqual(
    supportedAgents.map(({ value, label, hint }) => ({ value, label, hint })),
    adapterRegistry
      .filter(({ selection }) => selection === 'default')
      .map(({ name, label, hint }) => ({ value: name, label, hint })),
  );
  assert.deepEqual(normalizeAgents(['all']), [...defaultAgentNames]);
  assert.deepEqual(normalizeAgents(['claude-code']), ['claude-code']);
  assert.deepEqual(normalizeAgents(['cursor']), ['cursor']);
  assert.deepEqual(normalizeAgents(['deepseek']), ['deepseek']);
});

test('the default set is exactly the 47 dual-admitted registry IDs plus DeepSeek', () => {
  const classification = readClassification();
  const eligible = classification.entries
    .filter((entry) => entry.eligible)
    .map((entry) => entry.id);
  assert.equal(eligible.length, 47);
  assert.equal(classification.extensions.length, 1);
  assert.deepEqual(defaultAgentNames, [...eligible, 'deepseek']);
  assert.equal(defaultAgentNames.length, 48);
  // Specials stay registered for explicit selection but never enter the default set.
  assert.deepEqual(
    supportedAgentNames.filter((name) => !defaultAgentNames.includes(name)),
    ['claude-code', 'cursor'],
  );
  for (const name of ['claude-code', 'cursor'] as const) {
    assert.equal(getAdapterDefinition(name).selection, 'special');
    assert.equal(defaultAgentNames.includes(name), false);
  }
});

test('registry labels and the explicit skillsAgentId match the frozen classification', () => {
  const classification = readClassification();
  const audited = new Map(
    [...classification.entries, ...classification.extensions].map((entry) => [entry.id, entry]),
  );
  for (const entry of adapterRegistry) {
    const audit = audited.get(entry.name);
    assert.ok(audit, `${entry.name} must be classified in the frozen registry audit`);
    assert.equal(entry.label, audit.label);
    assert.equal(entry.skillsAgentId, audit.skillsAgentId);
  }
  // DeepSeek is the only declared install-ID exception; every other public name is used as-is.
  const exceptions = adapterRegistry.filter((entry) => entry.skillsAgentId !== undefined);
  assert.deepEqual(
    exceptions.map(({ name, skillsAgentId }) => ({ name, skillsAgentId })),
    [{ name: 'deepseek', skillsAgentId: 'pi' }],
  );
});

test('historical aliases and numeric selection fail closed', () => {
  for (const value of [
    'claude',
    'kimi',
    'kimi-code',
    'dsh',
    'deepseek-harness',
    'pi-agent',
    '0',
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
    '7',
    '8',
    '9',
    '1,2',
    '3 4',
  ]) {
    assert.throws(
      () => normalizeAgents([value]),
      (error: unknown) =>
        error instanceof KyrbisError &&
        error.code === 'CLI_USAGE' &&
        error.exitCode === 2 &&
        /Unsupported agent/.test(error.message),
      `alias/numeric selection must be rejected: ${value}`,
    );
  }
});

test('capabilities and labels always come from the registry entry', () => {
  for (const entry of adapterRegistry) {
    assert.deepEqual(adapterCapabilities(entry.name), entry.capabilities);
    assert.equal(getAdapterDefinition(entry.name).label, entry.label);
  }
});

test('eval adapter enum is derived from the same default set', () => {
  assert.deepEqual(evalAdapterEnum(), [...defaultAgentNames]);
  const result = checkEvalRunSchemaAdapterEnum(repositoryRoot);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.expected, evalAdapterEnum());
});

test('instruction format extension points cover every registry capability format', () => {
  const formats = new Set(
    adapterRegistry.map(({ capabilities }) => capabilities.instructionFormat),
  );
  for (const format of formats) {
    assert.ok(format in instructionFormats, `missing instruction format extension: ${format}`);
    const rendered = instructionRenderer(format)('body');
    assert.match(rendered, /managed-by: kyrbis/);
    assert.match(rendered, /body/);
  }
});

test('createAdapter preserves registry metadata for every registered host', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-registry-create-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'project'), { recursive: true });
  const env = {
    HOME: root,
    CODEX_HOME: join(root, 'codex'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    OPENCODE_CONFIG_DIR: join(root, 'opencode'),
    KIMI_CODE_HOME: join(root, 'kimi'),
    DSH_HOME: join(root, 'dsh'),
    PI_CODING_AGENT_DIR: join(root, 'pi'),
  };

  for (const entry of adapterRegistry) {
    const adapter = createAdapter(entry.name, { env, project: join(root, 'project') });
    assert.equal(adapter.name, entry.name);
    assert.equal(adapter.label, entry.label);
    assert.deepEqual(adapter.capabilities, entry.capabilities);
    assert.equal(adapter.skillsAgentId, entry.skillsAgentId ?? entry.name);
    assert.ok(adapter.instructions.length > 0);
  }
});

test('AgentName union stays aligned with registry order used by install records', () => {
  const names: AgentName[] = [
    'aider-desk',
    'amp',
    'antigravity',
    'antigravity-cli',
    'autohand-code',
    'augment',
    'bob',
    'openclaw',
    'cline',
    'codex',
    'fx',
    'kimi-code-cli',
    'pi',
    'warp',
    'zed',
    'codearts-agent',
    'codebuddy',
    'codestudio',
    'command-code',
    'continue',
    'cortex',
    'crush',
    'deepagents',
    'devin',
    'droid',
    'forgecode',
    'goose',
    'grok',
    'jazz',
    'junie',
    'kilo',
    'kimchi',
    'kiro-cli',
    'minimax-code',
    'mistral-vibe',
    'mux',
    'opencode',
    'posit-assistant',
    'qoder',
    'qoder-cn',
    'qwen-code',
    'reasonix',
    'rovodev',
    'roo',
    'windsurf',
    'zcode',
    'neovate',
    'deepseek',
    'claude-code',
    'cursor',
  ];
  assert.deepEqual(names, [...supportedAgentNames]);
});
