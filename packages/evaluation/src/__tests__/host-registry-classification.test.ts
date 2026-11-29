import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { test } from 'vitest';

const root = join(import.meta.dirname, '..', '..', '..', '..');

// Frozen by docs/design/2026-11-28-final-optimization-plan.md 4.7 for skills@1.7.6.
const PINNED_REGISTRY_DIGEST =
  'sha256:202d94a2ddc7924d740686bb3c12e5cba78135b85daf3cf936b0698e5d946720';
const VERIFIED_AT = '2026-11-28';

// 4.7.1 registry defaults, listed in skills@1.7.6 registry order (deepseek is an
// out-of-registry extension and is deliberately absent from this list).
const EXPECTED_ELIGIBLE_IDS = [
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
];

// 4.7.2 exclusion groups: each registry ID is excluded exactly once, for one primary reason.
const EXPECTED_EXCLUSION_GROUPS: Record<string, string[]> = {
  'user-excluded-special': ['claude-code', 'cursor'],
  'no-global-skill-target': ['eve', 'promptscript'],
  'not-independent-agent-host': [
    'universal',
    'astrbot',
    'inference-sh',
    'loaf',
    'mcpjam',
    'tinycloud',
    'zenflow',
  ],
  'project-only-or-non-agents-global': [
    'replit',
    'hermes-agent',
    'kode',
    'lingma',
    'openhands',
    'ona',
    'tabnine-cli',
    'trae',
    'trae-cn',
    'zencoder',
    'pochi',
    'adal',
  ],
  'host-config-change-or-discontinued': ['dexto', 'gemini-cli', 'github-copilot', 'iflow-cli'],
  'product-discontinued': ['firebender'],
  'unverified-insufficient-evidence': ['sarvam-code', 'codemaker', 'terramind', 'moxby'],
};

const DEEPSEEK_EVIDENCE_URLS = [
  'https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/context/agent-instructions/README.md',
  'https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/skills',
];

interface ClassificationEntry {
  id: string;
  label: string;
  eligible: boolean;
  default: boolean;
  reasonCode: string;
  globalAgentsPath: string | null;
  alternateGlobalAgentsPaths?: string[];
  globalSkillsPath: string | null;
  evidenceUrls: string[];
  verifiedAt: string;
  note?: string;
  inRegistry?: boolean;
  skillsAgentId?: string;
}

interface Classification {
  schemaVersion: number;
  skillsRegistry: {
    package: string;
    version: string;
    sourcePath: string;
    repositoryUrl: string;
    idCount: number;
    digest: { algorithm: string; canonicalization: string; value: string };
  };
  decisionSource: { path: string; section: string };
  counts: {
    registryIds: number;
    eligible: number;
    excluded: number;
    extensions: number;
    defaultSet: number;
  };
  reasonCodes: Record<string, string>;
  entries: ClassificationEntry[];
  extensions: ClassificationEntry[];
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(join(root, path), 'utf8'));
}

function readClassification(): Classification {
  return readJson(
    'packages/evaluation/catalog/hosts/host-registry-classification.v1.json',
  ) as Classification;
}

/** Ordered canonical IDs and global skill paths from the pinned skills@1.7.6 docs table. */
function readSkillsRegistryTable(): {
  ids: string[];
  globalSkillPaths: Map<string, string | null>;
} {
  const markdown = readFileSync(join(root, 'node_modules/skills/docs/agents.md'), 'utf8');
  const table = markdown
    .split('<!-- supported-agents:start -->')[1]
    ?.split('<!-- supported-agents:end -->')[0];
  assert.ok(table, 'skills docs/agents.md must contain the supported-agents table');
  const ids: string[] = [];
  const globalSkillPaths = new Map<string, string | null>();
  for (const line of table.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map((cell) => cell.trim());
    const agentCell = cells[2];
    if (!agentCell || agentCell === '`--agent`' || /^-+$/.test(agentCell)) continue;
    const globalCell = (cells[4] ?? '').replace(/^`|`$/g, '');
    const globalPath = globalCell.startsWith('N/A') ? null : globalCell.replace(/\/$/, '');
    for (const match of agentCell.matchAll(/`([^`]+)`/g)) {
      ids.push(match[1] as string);
      globalSkillPaths.set(match[1] as string, globalPath);
    }
  }
  return { ids, globalSkillPaths };
}

/** Top-level agent IDs and displayNames from the pinned skills@1.7.6 registry code. */
function readSkillsRegistryCode(): Map<string, string> {
  const source = readFileSync(join(root, 'node_modules/skills/dist/cli.mjs'), 'utf8');
  const start = source.indexOf('const agents = {');
  assert.ok(start >= 0, 'skills dist/cli.mjs must declare the agents registry');
  let depth = 0;
  let end = -1;
  let quote: string | null = null;
  let escaped = false;
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    const char = source[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  assert.ok(end > start, 'agents registry block must be closed');
  const block = source.slice(start, end + 1);
  const displayNames = new Map<string, string>();
  for (const match of block.matchAll(/^\t(?:"([^"]+)"|([A-Za-z0-9_-]+)):\s*\{([\s\S]*?)\n\t\}/gm)) {
    const id = (match[1] ?? match[2]) as string;
    const displayName = match[3]?.match(/displayName:\s*"([^"]+)"/)?.[1];
    assert.ok(displayName, `registry agent ${id} must declare a displayName`);
    displayNames.set(id, displayName);
  }
  return displayNames;
}

function registryDigest(ids: string[]): string {
  return `sha256:${createHash('sha256')
    .update(`${JSON.stringify(ids)}\n`)
    .digest('hex')}`;
}

const schema = readJson(
  'packages/evaluation/catalog/hosts/host-registry-classification.schema.json',
) as object;
const validateSchema = new Ajv2020({ allErrors: true, strict: true }).compile(schema);

/**
 * Full mechanical acceptance check: schema, pinned registry digest, completeness,
 * 47+32 partition, DeepSeek extension, disjointness, and registry order.
 * Throws on the first violated contract so negative tests can reuse it.
 */
function verifyClassification(data: Classification): void {
  assert.equal(validateSchema(data), true, JSON.stringify(validateSchema.errors));

  const skillsPackage = readJson('node_modules/skills/package.json') as { version: string };
  assert.equal(skillsPackage.version, '1.7.6');
  assert.equal(data.skillsRegistry.version, skillsPackage.version);

  const { ids: registryIds, globalSkillPaths } = readSkillsRegistryTable();
  const displayNames = readSkillsRegistryCode();
  assert.equal(registryIds.length, 79);
  assert.deepEqual([...displayNames.keys()].sort(), [...registryIds].sort());

  // Completeness + order: entries must be exactly the registry IDs in table order.
  const entryIds = data.entries.map((entry) => entry.id);
  assert.equal(entryIds.length, 79);
  assert.equal(new Set(entryIds).size, 79, 'registry IDs must be classified exactly once');
  assert.deepEqual(entryIds, registryIds, 'entries must follow the skills registry table order');

  // Pinned digest over the canonical ordered ID JSON + LF.
  assert.equal(registryDigest(entryIds), PINNED_REGISTRY_DIGEST);
  assert.equal(data.skillsRegistry.digest.value, PINNED_REGISTRY_DIGEST);

  // 47 eligible/default + 32 excluded, disjoint, covering all 79.
  const eligible = data.entries.filter((entry) => entry.eligible);
  const excluded = data.entries.filter((entry) => !entry.eligible);
  assert.equal(eligible.length, 47);
  assert.equal(excluded.length, 32);
  assert.deepEqual(
    eligible.map((entry) => entry.id),
    EXPECTED_ELIGIBLE_IDS,
  );
  const expectedExcluded = new Map(
    Object.entries(EXPECTED_EXCLUSION_GROUPS).flatMap(([reasonCode, ids]) =>
      ids.map((id) => [id, reasonCode]),
    ),
  );
  assert.equal(expectedExcluded.size, 32);
  for (const entry of excluded) {
    assert.equal(entry.default, false, `${entry.id} excluded entries must not be default`);
    assert.equal(
      entry.globalAgentsPath,
      null,
      `${entry.id} has no admitted global AGENTS contract`,
    );
    assert.equal(
      entry.reasonCode,
      expectedExcluded.get(entry.id),
      `${entry.id} must carry its design 4.7.2 primary exclusion reason`,
    );
  }
  for (const entry of eligible) {
    assert.equal(entry.default, true, `${entry.id} eligible entries are next-cycle defaults`);
    assert.equal(entry.reasonCode, 'dual-admission-verified');
    assert.ok(entry.globalAgentsPath, `${entry.id} must record a global AGENTS.md path`);
    assert.ok(entry.globalSkillsPath, `${entry.id} must record a global skill target`);
  }
  // unverified hosts stay ineligible; user-excluded hosts stay out of the default set.
  for (const id of EXPECTED_EXCLUSION_GROUPS['unverified-insufficient-evidence'] ?? []) {
    const entry = data.entries.find((candidate) => candidate.id === id);
    assert.equal(entry?.eligible, false, `${id} unverified must remain ineligible`);
  }
  for (const id of ['claude-code', 'cursor']) {
    const entry = data.entries.find((candidate) => candidate.id === id);
    assert.equal(entry?.reasonCode, 'user-excluded-special');
    assert.equal(entry?.default, false);
  }

  // Every entry carries evidence, the audit date, and the registry skill target.
  for (const entry of data.entries) {
    assert.equal(entry.verifiedAt, VERIFIED_AT);
    assert.ok(entry.label.length > 0);
    assert.ok(entry.evidenceUrls.length >= 1);
    for (const url of entry.evidenceUrls) assert.match(url, /^https:\/\/\S+$/);
    assert.equal(
      entry.globalSkillsPath,
      globalSkillPaths.get(entry.id) ?? null,
      `${entry.id} globalSkillsPath must match the pinned skills registry`,
    );
    if (!entry.eligible) {
      assert.equal(
        entry.label,
        displayNames.get(entry.id),
        `${entry.id} label must match skills displayName`,
      );
    }
  }
  assert.deepEqual(
    data.entries.filter((entry) => entry.globalSkillsPath === null).map((entry) => entry.id),
    ['eve', 'promptscript'],
    'only the two project-only registry agents lack a global skill target',
  );

  // DeepSeek: exactly one explicit out-of-registry default extension, skillsAgentId=pi.
  assert.equal(data.extensions.length, 1);
  const [deepseek] = data.extensions;
  assert.ok(deepseek);
  assert.equal(deepseek.id, 'deepseek');
  assert.equal(deepseek.inRegistry, false);
  assert.equal(
    entryIds.includes('deepseek'),
    false,
    'deepseek must not intersect the registry IDs',
  );
  assert.equal(deepseek.skillsAgentId, 'pi');
  assert.equal(deepseek.eligible, true);
  assert.equal(deepseek.default, true);
  assert.equal(deepseek.reasonCode, 'explicit-shared-extension');
  // biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell parameter expansion in a path contract
  assert.equal(deepseek.globalAgentsPath, '${DSH_HOME:-~/.dsh}/AGENTS.md');
  assert.deepEqual(deepseek.alternateGlobalAgentsPaths, [
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell parameter expansion in a path contract
    '${DSH_AGENTS_HOME:-~/.agents}/AGENTS.md',
  ]);
  // biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell parameter expansion in a path contract
  assert.equal(deepseek.globalSkillsPath, '${DSH_AGENTS_HOME:-~/.agents}/skills');
  assert.deepEqual(deepseek.evidenceUrls, DEEPSEEK_EVIDENCE_URLS);
  assert.equal(deepseek.verifiedAt, VERIFIED_AT);

  // Declared counts must match the computed partition; default set = 47 + DeepSeek.
  assert.deepEqual(data.counts, {
    registryIds: 79,
    eligible: eligible.length,
    excluded: excluded.length,
    extensions: data.extensions.length,
    defaultSet: eligible.length + data.extensions.length,
  });
  assert.equal(data.counts.defaultSet, 48);

  // The roster decision source must exist in the repository.
  assert.equal(existsSync(join(root, data.decisionSource.path)), true);
  const design = readFileSync(join(root, data.decisionSource.path), 'utf8');
  const section471 = design.split('#### 4.7.1')[1]?.split('#### 4.7.2')[0] ?? '';
  const section472 = design.split('#### 4.7.2')[1]?.split('## 5.')[0] ?? '';
  for (const id of EXPECTED_ELIGIBLE_IDS) {
    assert.ok(section471.includes(`| \`${id}\` |`), `design 4.7.1 must list ${id}`);
  }
  assert.ok(section471.includes('| `deepseek` |'), 'design 4.7.1 must list the deepseek extension');
  for (const id of expectedExcluded.keys()) {
    assert.ok(section472.includes(`\`${id}\``), `design 4.7.2 must list ${id}`);
  }
}

test('classification artifact satisfies schema, pinned digest, and the full 47+32+DeepSeek contract', () => {
  verifyClassification(readClassification());
});

test('registry digest is recomputed from the installed skills@1.7.6 table, not trusted from the artifact', () => {
  const { ids } = readSkillsRegistryTable();
  assert.equal(ids.length, 79);
  assert.equal(registryDigest(ids), PINNED_REGISTRY_DIGEST);
  const data = readClassification();
  assert.deepEqual(
    data.entries.map((entry) => entry.id),
    ids,
  );
  // Eligible defaults keep the registry relative order (design 4.7.1 table order).
  const eligiblePositions = EXPECTED_ELIGIBLE_IDS.map((id) => ids.indexOf(id));
  assert.ok(eligiblePositions.every((position) => position >= 0));
  assert.deepEqual(
    eligiblePositions,
    [...eligiblePositions].sort((a, b) => a - b),
  );
});

test('classification rejects reordered entries because the digest pins table order', () => {
  const data = readClassification();
  const [first, second] = [data.entries[0], data.entries[1]];
  assert.ok(first && second);
  data.entries[0] = second;
  data.entries[1] = first;
  assert.throws(() => verifyClassification(data), /registry table order|digest/);
});

test('classification rejects a dropped or duplicated registry ID', () => {
  const dropped = readClassification();
  dropped.entries.pop();
  assert.throws(() => verifyClassification(dropped), /schema|79/);

  const duplicated = readClassification();
  const last = duplicated.entries[duplicated.entries.length - 1];
  assert.ok(last);
  last.id = duplicated.entries[0]?.id ?? last.id;
  assert.throws(() => verifyClassification(duplicated), /schema|exactly once|digest|order/);
});

test('classification rejects flipping an excluded host to eligible or into the default set', () => {
  const data = readClassification();
  const firebender = data.entries.find((entry) => entry.id === 'firebender');
  assert.ok(firebender);
  firebender.eligible = true;
  firebender.default = true;
  firebender.reasonCode = 'dual-admission-verified';
  assert.throws(() => verifyClassification(data), /47|eligible|design 4\.7\.1/);
});

test('classification rejects admitting an unverified host', () => {
  const data = readClassification();
  const moxby = data.entries.find((entry) => entry.id === 'moxby');
  assert.ok(moxby);
  moxby.eligible = true;
  moxby.default = true;
  assert.throws(() => verifyClassification(data), /47|eligible|unverified/);
});

test('classification rejects tampering with the pinned digest or skills version', () => {
  const tamperedDigest = readClassification();
  tamperedDigest.skillsRegistry.digest.value = `sha256:${'0'.repeat(64)}`;
  assert.throws(() => verifyClassification(tamperedDigest), /schema/);

  const tamperedVersion = readClassification();
  tamperedVersion.skillsRegistry.version = '1.7.7';
  assert.throws(() => verifyClassification(tamperedVersion), /schema/);
});

test('classification rejects a hidden DeepSeek alias or a second extension', () => {
  const hiddenAlias = readClassification();
  const extension = hiddenAlias.extensions[0];
  assert.ok(extension);
  extension.skillsAgentId = 'deepseek';
  assert.throws(() => verifyClassification(hiddenAlias), /schema/);

  const registryCreep = readClassification();
  const deepseek = registryCreep.extensions[0];
  assert.ok(deepseek);
  registryCreep.entries.push(structuredClone(deepseek));
  assert.throws(() => verifyClassification(registryCreep), /schema|79/);

  const extraExtension = readClassification();
  const second = structuredClone(extraExtension.extensions[0] as ClassificationEntry);
  second.id = 'oh-my-pi';
  extraExtension.extensions.push(second);
  assert.throws(() => verifyClassification(extraExtension), /schema/);
});

test('classification rejects missing DeepSeek shared-directory evidence', () => {
  const data = readClassification();
  const extension = data.extensions[0];
  assert.ok(extension);
  extension.globalSkillsPath = '~/.dsh/skills';
  assert.throws(() => verifyClassification(data), /~\/\.agents|skills/);

  const missingEvidence = readClassification();
  const target = missingEvidence.extensions[0];
  assert.ok(target);
  target.evidenceUrls = [DEEPSEEK_EVIDENCE_URLS[0] as string];
  assert.throws(() => verifyClassification(missingEvidence), /evidence|https|deepseek/);
});

test('classification rejects eligible entries without global paths or with unknown fields', () => {
  const missingPath = readClassification();
  const codex = missingPath.entries.find((entry) => entry.id === 'codex');
  assert.ok(codex);
  codex.globalAgentsPath = null;
  assert.throws(() => verifyClassification(missingPath), /global AGENTS/);

  const unknownField = readClassification();
  (unknownField.entries[0] as unknown as Record<string, unknown>).alias = 'aider';
  assert.throws(() => verifyClassification(unknownField), /schema/);

  const staleAudit = readClassification();
  const entry = staleAudit.entries[0];
  assert.ok(entry);
  entry.verifiedAt = '2026-11-29';
  assert.throws(() => verifyClassification(staleAudit), /schema/);
});
