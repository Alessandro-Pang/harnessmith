import { createHash } from 'node:crypto';
import type { EvaluationCase } from '../suites/registry/eval-suite-registry.js';
import { createClaudeAdapter } from './claude/claude-adapter.js';
import { isClaudeCoreCase } from './claude/claude-core.js';
import { createCodexAdapter } from './codex/codex-adapter.js';
import type { HostAdapter } from './host-adapter.js';
import { createOpenCodeAdapter } from './opencode/opencode-adapter.js';
import { isOpenCodeSupportedCase } from './opencode/opencode-support.js';

const adapterFactories: Readonly<Record<string, () => HostAdapter>> = {
  codex: createCodexAdapter,
  'claude-code': createClaudeAdapter,
  opencode: createOpenCodeAdapter,
};

export function registeredHostAdapters(): string[] {
  return Object.keys(adapterFactories);
}

/**
 * Resolve one adapter from an explicit factory map and fail closed when the
 * factory returns an adapter whose identity does not match the requested id.
 * Keeping the map a parameter lets the dispatch contract be exercised without
 * mutating the live registry.
 */
export function resolveHostAdapterFrom(
  adapterId: string,
  factories: Readonly<Record<string, () => HostAdapter>>,
): HostAdapter {
  const factory = factories[adapterId];
  if (!factory)
    throw new Error(
      `Unknown host adapter: ${adapterId}. Registered adapters: ${Object.keys(factories).join(', ')}`,
    );
  const adapter = factory();
  if (adapter.id !== adapterId)
    throw new Error(
      `Host adapter ${adapterId} resolved to a mismatched adapter identity: ${adapter.id}`,
    );
  return adapter;
}

/** Resolve one registered HostAdapter; unknown ids fail closed before any execution. */
export function resolveHostAdapter(adapterId: string): HostAdapter {
  return resolveHostAdapterFrom(adapterId, adapterFactories);
}

/**
 * Executable case support per adapter. `full` adapters attempt every registry
 * case by default; an optional per-case `supports` predicate marks individual
 * cases whose chain is not executable today as suite-owned
 * `evaluator-inconclusive` without a host call, without weakening `full`
 * selection (`core` selection stays unavailable). `core` adapters declare an
 * explicit subset and the suite classifies all remaining cases the same way.
 */
export type HostAdapterCaseSupport =
  | { mode: 'full'; supports?: (entry: EvaluationCase) => boolean }
  | { mode: 'core'; supports: (entry: EvaluationCase) => boolean };

const adapterCaseSupport: Readonly<Record<string, HostAdapterCaseSupport>> = {
  codex: { mode: 'full' },
  'claude-code': { mode: 'core', supports: isClaudeCoreCase },
  opencode: { mode: 'full', supports: isOpenCodeSupportedCase },
};

export function hostAdapterCaseSupport(adapterId: string): HostAdapterCaseSupport {
  const support = adapterCaseSupport[adapterId];
  if (!support) throw new Error(`Unknown host adapter case support: ${adapterId}`);
  return support;
}

/**
 * Per-adapter dispatch identity (design §9.2). The dispatch-only registry file
 * is excluded from the shared evaluator-contract digest, so each resolved
 * adapter's dispatch identity is folded into its own `hostAdapterDigest`
 * instead. It binds the requested id, the actual resolved adapter id and
 * reasoning effort, the factory identity/source, and the declared case support.
 *
 * The identity is scoped to a single adapter: replacing or wrapping one host's
 * factory changes only that host's digest, while registering an unrelated new
 * adapter leaves every existing host's digest untouched.
 */
export function adapterDispatchDigest(
  adapterId: string,
  factories: Readonly<Record<string, () => HostAdapter>>,
  caseSupport: Readonly<Record<string, HostAdapterCaseSupport>>,
): string {
  const factory = factories[adapterId];
  if (!factory)
    throw new Error(
      `Unknown host adapter: ${adapterId}. Registered adapters: ${Object.keys(factories).join(', ')}`,
    );
  const support = caseSupport[adapterId];
  if (!support) throw new Error(`Unknown host adapter case support: ${adapterId}`);
  const adapter = factory();
  const identity = {
    requestedId: adapterId,
    adapterId: adapter.id,
    reasoningEffort: adapter.reasoningEffort,
    factoryName: factory.name,
    factorySource: factory.toString(),
    caseSupport:
      support.mode === 'core'
        ? { mode: 'core' as const, supportsSource: support.supports.toString() }
        : support.supports
          ? { mode: 'full' as const, supportsSource: support.supports.toString() }
          : { mode: 'full' as const },
  };
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

/** Dispatch identity of one live registered adapter, for its `hostAdapterDigest`. */
export function hostAdapterDispatchIdentity(adapterId: string): string {
  return adapterDispatchDigest(adapterId, adapterFactories, adapterCaseSupport);
}
