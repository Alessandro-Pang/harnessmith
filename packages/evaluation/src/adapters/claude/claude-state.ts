/**
 * Claude Code candidate-CLI process runtime (adapter-side env concern). Digests
 * and the independent before/after state reader are shared in `src/memory`;
 * only the Claude environment allowlist stays here.
 */
import {
  createMemoryProcessRuntime,
  type MemoryProcessResult,
} from '../../memory/memory-process.js';
import { createClaudeEnvironment } from './claude-environment.js';

export type ClaudeProcessResult = MemoryProcessResult;

/** Bounded synchronous runtime for candidate Harness CLI calls (never the host model). */
export function createClaudeProcessRuntime(repo: string) {
  return createMemoryProcessRuntime({
    repo,
    createEnvironment: (overrides) => createClaudeEnvironment(overrides ?? {}),
  });
}
