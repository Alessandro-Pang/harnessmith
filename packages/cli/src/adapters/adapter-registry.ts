import type { AdapterCapabilities, AgentName } from '../shared/scope-types.js';

/**
 * Declarative Adapter Registry — single source of truth for host identity metadata.
 * Path resolution, env vars, and ignore rules stay in adapters.ts.
 * This is not a plugin loader: only built-in entries are registered.
 *
 * The default set is the 47 dual-admitted skills@1.7.6 registry IDs (design 4.7.1 table
 * order) plus the explicit `deepseek` extension. Public names equal the skills-cli Agent
 * IDs; there are no aliases. `claude-code` and `cursor` remain explicit special adapters
 * and are never selected by `--agent all`. Paths, evidence URLs, and the frozen 79-candidate
 * classification live in packages/evaluation/catalog/hosts/host-registry-classification.v1.json (skills@1.7.6 digest
 * pinned there); adapter conformance tests bind this registry to that artifact.
 */

const defaultAdapterEnforcement = {
  fileOwnership: 'kyrbis',
  instructions: 'advisory',
  permissions: 'host-owned',
} as const satisfies AdapterCapabilities['enforcement'];

const defaultGlobalCapabilities = {
  scope: 'global',
  instructionFormat: 'markdown',
  nativeRuleActivation: 'host-default',
  enforcement: defaultAdapterEnforcement,
} as const satisfies AdapterCapabilities;

interface AdapterRegistryEntry {
  readonly name: AgentName;
  readonly label: string;
  readonly hint: string;
  /** `default` members form `--agent all`, capabilities, and the Eval enum; `special` is explicit-only. */
  readonly selection: 'default' | 'special';
  /**
   * Explicit skills-cli install ID; absent means the public name is used unchanged.
   * DeepSeek is the only declared exception (`pi` installs into shared `~/.agents/skills`).
   */
  readonly skillsAgentId?: string;
  readonly capabilities: AdapterCapabilities;
}

function defaultGlobal(name: AgentName, label: string): AdapterRegistryEntry {
  return {
    name,
    label,
    hint: 'global configuration',
    selection: 'default',
    capabilities: defaultGlobalCapabilities,
  };
}

export const adapterRegistry: readonly AdapterRegistryEntry[] = [
  defaultGlobal('aider-desk', 'AiderDesk'),
  defaultGlobal('amp', 'Amp'),
  defaultGlobal('antigravity', 'Antigravity App/IDE'),
  defaultGlobal('antigravity-cli', 'Antigravity CLI'),
  defaultGlobal('autohand-code', 'Autohand Code'),
  defaultGlobal('augment', 'Augment Code'),
  defaultGlobal('bob', 'IBM Bob'),
  defaultGlobal('openclaw', 'OpenClaw'),
  defaultGlobal('cline', 'Cline'),
  defaultGlobal('codex', 'Codex'),
  defaultGlobal('fx', 'fx'),
  defaultGlobal('kimi-code-cli', 'Kimi Code CLI'),
  defaultGlobal('pi', 'Pi'),
  defaultGlobal('warp', 'Warp'),
  defaultGlobal('zed', 'Zed Agent'),
  defaultGlobal('codearts-agent', 'CodeArts Agent'),
  defaultGlobal('codebuddy', 'CodeBuddy Code'),
  defaultGlobal('codestudio', 'BoldCreate（原 Code Studio）'),
  defaultGlobal('command-code', 'Command Code'),
  defaultGlobal('continue', 'Continue'),
  defaultGlobal('cortex', 'Snowflake Cortex Code'),
  defaultGlobal('crush', 'Crush'),
  defaultGlobal('deepagents', 'Deep Agents Code'),
  defaultGlobal('devin', 'Devin CLI'),
  defaultGlobal('droid', 'Factory Droid'),
  defaultGlobal('forgecode', 'ForgeCode'),
  defaultGlobal('goose', 'goose'),
  defaultGlobal('grok', 'Grok Build'),
  defaultGlobal('jazz', 'Jazz CLI'),
  defaultGlobal('junie', 'Junie CLI'),
  defaultGlobal('kilo', 'Kilo Code'),
  defaultGlobal('kimchi', 'Kimchi Coding CLI'),
  defaultGlobal('kiro-cli', 'Kiro CLI'),
  defaultGlobal('minimax-code', 'MiniMax Code'),
  defaultGlobal('mistral-vibe', 'Mistral Vibe'),
  defaultGlobal('mux', 'Xum（原 Mux）'),
  defaultGlobal('opencode', 'OpenCode'),
  defaultGlobal('posit-assistant', 'Posit Assistant'),
  defaultGlobal('qoder', 'Qoder CLI'),
  defaultGlobal('qoder-cn', 'Qoder CLI CN'),
  defaultGlobal('qwen-code', 'Qwen Code'),
  defaultGlobal('reasonix', 'Reasonix'),
  defaultGlobal('rovodev', 'Rovo Dev CLI'),
  defaultGlobal('roo', 'Roo Code'),
  defaultGlobal('windsurf', 'Devin Desktop（原 Windsurf）'),
  defaultGlobal('zcode', 'ZCode'),
  defaultGlobal('neovate', 'Neovate Code'),
  { ...defaultGlobal('deepseek', 'DeepSeek Harness'), skillsAgentId: 'pi' },
  { ...defaultGlobal('claude-code', 'Claude Code'), selection: 'special' },
  {
    name: 'cursor',
    label: 'Cursor',
    hint: 'current project',
    selection: 'special',
    capabilities: {
      scope: 'project',
      instructionFormat: 'mdc',
      nativeRuleActivation: 'always',
      enforcement: defaultAdapterEnforcement,
    },
  },
];

export type { AgentName };

type AdapterDefinition = AdapterRegistryEntry;

/** Every registered adapter, including explicit specials; not the `--agent all` set. */
export const supportedAgentNames: readonly AgentName[] = adapterRegistry.map(({ name }) => name);

/** The public default set: `--agent all`, capabilities listing, and the Eval adapter enum. */
export const defaultAgentNames: readonly AgentName[] = adapterRegistry
  .filter(({ selection }) => selection === 'default')
  .map(({ name }) => name);

const definitionsByName = new Map<string, AdapterDefinition>(
  adapterRegistry.map((entry) => [entry.name, entry]),
);

export function getAdapterDefinition(name: AgentName): AdapterDefinition {
  const definition = definitionsByName.get(name);
  if (!definition) {
    throw new Error(`Unknown adapter registry entry: ${name}`);
  }
  return definition;
}

export function isRegisteredAgentName(value: unknown): value is AgentName {
  return typeof value === 'string' && definitionsByName.has(value);
}

/** Eval run.schema.json `host.adapter.enum` must match the default set exactly. */
export function evalAdapterEnum(): AgentName[] {
  return [...defaultAgentNames];
}
