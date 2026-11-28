import type { AdapterCapabilities, AgentName } from '../shared/scope-types.js';

/**
 * Declarative Adapter Registry — single source of truth for host identity metadata.
 * Path resolution, env vars, and ignore rules stay in adapters.ts.
 * This is not a plugin loader: only built-in entries are registered.
 */

const defaultAdapterEnforcement = {
  fileOwnership: 'harnessmith',
  instructions: 'advisory',
  permissions: 'host-owned',
} as const satisfies AdapterCapabilities['enforcement'];

interface AdapterRegistryEntry {
  readonly name: AgentName;
  readonly label: string;
  /** Extra documented CLI aliases; selection never accepts positional numbers. */
  readonly aliases: readonly string[];
  readonly hint: string;
  readonly capabilities: AdapterCapabilities;
}

export const adapterRegistry = [
  {
    name: 'codex',
    label: 'Codex',
    aliases: [],
    hint: 'global configuration',
    capabilities: {
      scope: 'global',
      instructionFormat: 'markdown',
      nativeRuleActivation: 'host-default',
      enforcement: defaultAdapterEnforcement,
    },
  },
  {
    name: 'cursor',
    label: 'Cursor',
    aliases: [],
    hint: 'current project',
    capabilities: {
      scope: 'project',
      instructionFormat: 'mdc',
      nativeRuleActivation: 'always',
      enforcement: defaultAdapterEnforcement,
    },
  },
  {
    name: 'claude',
    label: 'Claude Code',
    aliases: ['claude-code'],
    hint: 'global configuration',
    capabilities: {
      scope: 'global',
      instructionFormat: 'markdown',
      nativeRuleActivation: 'host-default',
      enforcement: defaultAdapterEnforcement,
    },
  },
  {
    name: 'opencode',
    label: 'OpenCode',
    aliases: [],
    hint: 'global configuration',
    capabilities: {
      scope: 'global',
      instructionFormat: 'markdown',
      nativeRuleActivation: 'host-default',
      enforcement: defaultAdapterEnforcement,
    },
  },
  {
    name: 'kimi',
    label: 'Kimi Code CLI',
    aliases: ['kimi-code'],
    hint: 'global configuration',
    capabilities: {
      scope: 'global',
      instructionFormat: 'markdown',
      nativeRuleActivation: 'host-default',
      enforcement: defaultAdapterEnforcement,
    },
  },
  {
    name: 'zed',
    label: 'Zed Agent',
    aliases: [],
    hint: 'global configuration',
    capabilities: {
      scope: 'global',
      instructionFormat: 'markdown',
      nativeRuleActivation: 'host-default',
      enforcement: defaultAdapterEnforcement,
    },
  },
  {
    name: 'deepseek',
    label: 'DeepSeek Harness',
    aliases: ['dsh', 'deepseek-harness'],
    hint: 'global configuration',
    capabilities: {
      scope: 'global',
      instructionFormat: 'markdown',
      nativeRuleActivation: 'host-default',
      enforcement: defaultAdapterEnforcement,
    },
  },
  {
    name: 'pi',
    label: 'Pi Agent',
    aliases: ['pi-agent'],
    hint: 'global configuration',
    capabilities: {
      scope: 'global',
      instructionFormat: 'markdown',
      nativeRuleActivation: 'host-default',
      enforcement: defaultAdapterEnforcement,
    },
  },
] as const satisfies readonly AdapterRegistryEntry[];

export type { AgentName };

type AdapterDefinition = (typeof adapterRegistry)[number];

export const supportedAgentNames: readonly AgentName[] = adapterRegistry.map(({ name }) => name);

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

/** Only declared aliases map to canonical names; numeric selection fails closed. */
export function adapterAliasMap(): Map<string, AgentName> {
  const aliases = new Map<string, AgentName>();
  for (const entry of adapterRegistry) {
    for (const alias of entry.aliases) aliases.set(alias, entry.name);
  }
  return aliases;
}

/** Eval run.schema.json `host.adapter.enum` must match this list exactly. */
export function evalAdapterEnum(): AgentName[] {
  return [...supportedAgentNames];
}
