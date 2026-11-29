import { KyrbisError } from '../shared/errors.js';
import type { AgentName } from '../shared/scope-types.js';
import {
  adapterRegistry,
  defaultAgentNames,
  isRegisteredAgentName,
  supportedAgentNames,
} from './adapter-registry.js';

/**
 * Registry-derived selection options for the interactive agent picker and `all` expansion.
 * Only the default set is offered; special adapters (claude-code, cursor) stay explicit-only.
 */
export const supportedAgents = adapterRegistry
  .filter(({ selection }) => selection === 'default')
  .map(({ name, label, hint }) => ({
    value: name,
    label,
    hint,
  }));

export function isAgentName(value: unknown): value is AgentName {
  return isRegisteredAgentName(value);
}

/** Public names are the canonical skills-cli IDs; there are no aliases or numeric selection. */
export function normalizeAgents(values: string[]): AgentName[] {
  const expanded = values.flatMap((value) =>
    value.toLowerCase() === 'all' ? [...defaultAgentNames] : value.split(/[\s,]+/),
  );
  const agents = [...new Set(expanded.filter(Boolean))];
  const known = new Set<string>(supportedAgentNames);
  const invalid = agents.filter((value) => !known.has(value));
  if (invalid.length > 0)
    throw new KyrbisError('CLI_USAGE', `Unsupported agent: ${invalid.join(', ')}`, 2, {
      reason: 'unsupported-agent',
    });
  return agents as AgentName[];
}
