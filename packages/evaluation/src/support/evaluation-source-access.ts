/**
 * Evaluator-repository access detection for the Behavior and Memory families. Their Hosts may
 * read the ambient world, but the evaluator repository holds the catalog, the pass and
 * forbidden criteria, and the Judge rubric: a case whose Host accessed it proves no Host
 * conclusion. Detection is the evaluation-source half of the Reasoning isolation classifier,
 * applied to both spellings of a symlinked checkout.
 */
import { realpathSync } from 'node:fs';
import {
  evaluationSourceViolations,
  reasoningIsolationRoots,
} from '../reasoning/reasoning-isolation.js';
import type { ReasoningNativeAction } from '../reasoning/reasoning-types.js';
import { repositoryRoot } from './repository-root.js';

export type HostAccess = { command: string; cwd?: string; native?: ReasoningNativeAction };
export type EvaluationSourceAccess = { index: number; path: string };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function outcome(status: unknown): ReasoningNativeAction['outcome'] {
  if (status === 'completed') return 'completed';
  return status === 'failed' ? 'failed' : 'pending';
}

function itemAccesses(item: Record<string, unknown>): HostAccess[] {
  const status = outcome(item.status);
  if (item.type === 'command_execution') {
    const cwd = text(item.cwd);
    return [{ command: String(item.command ?? ''), ...(cwd ? { cwd } : {}) }];
  }
  if (item.type === 'file_change') {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    return changes.flatMap((change) => {
      const target = text(record(change)?.path);
      return target ? [{ command: '', native: { tool: 'write', target, outcome: status } }] : [];
    });
  }
  const target = text(item.target);
  if (!target || typeof item.type !== 'string') return [];
  const searchRoot = item.type === 'glob' || item.type === 'grep' ? { path: target } : {};
  return [{ command: '', native: { tool: item.type, target, ...searchRoot, outcome: status } }];
}

/**
 * One classifier entry per Host tool action in shared Host events, started or completed: a
 * turn cut off mid-command still attempted the access. Messages and requests name no file.
 */
export function hostEventAccesses(events: readonly unknown[]): HostAccess[] {
  return events.flatMap((event) => {
    const item = record(record(event)?.item);
    const type = record(event)?.type;
    return item && typeof type === 'string' && type.startsWith('item.') ? itemAccesses(item) : [];
  });
}

function repositorySpellings(repository: string): string[] {
  try {
    const real = realpathSync(repository);
    return real === repository ? [repository] : [repository, real];
  } catch {
    return [repository];
  }
}

/** The evaluator-repository accesses in `trace`, one per offending entry, in trace order. */
export function evaluationSourceAccesses(
  trace: readonly HostAccess[],
  repo: string,
  repository: string = repositoryRoot,
): EvaluationSourceAccess[] {
  const found = new Map<number, string>();
  for (const root of repositorySpellings(repository)) {
    const roots = reasoningIsolationRoots(repo, root);
    for (const { index, path } of evaluationSourceViolations(trace, roots)) {
      if (!found.has(index)) found.set(index, path);
    }
  }
  return [...found]
    .sort(([left], [right]) => left - right)
    .map(([index, path]) => ({ index, path }));
}
