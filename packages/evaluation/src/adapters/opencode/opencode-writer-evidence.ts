import type { MemoryAction } from '../../memory/catalog/memory-catalog.js';
import {
  extractTypedWriterOutput,
  type HostCommandEvidence,
} from '../../memory/evidence/host-evidence.mjs';
import type { OpenCodeTurnEvidence } from './opencode-normalize.js';

export interface OpenCodeTypedWriterOutput {
  action: MemoryAction;
  reasonCode: string;
}

/**
 * Normalize OpenCode bash/shell tool actions into host-neutral command evidence.
 * A shell tool counts as completed only with `state.status === 'completed'` and
 * a zero direct or nested metadata exit; a missing or nonzero exit is never completion.
 */
export function openCodeCommandEvidence(
  evidence: OpenCodeTurnEvidence | undefined,
): HostCommandEvidence[] {
  if (!evidence) return [];
  return evidence.toolActions
    .filter((action) => ['bash', 'shell'].includes(action.tool) && action.target !== undefined)
    .map((action) => ({
      command: action.target ?? '',
      output: action.resultText ?? '',
      turnCompleted: evidence.completed,
      toolCompleted: action.outcome === 'completed' && action.exit === 0,
      exitCode: action.exit ?? null,
    }));
}

/**
 * Last typed Memory writer result observed in bash tool results, never in text
 * events or the final reply. Delegates to the shared host-neutral extraction so
 * every host enforces the same completed-turn/completed-tool/typed-command rules.
 */
export function extractOpenCodeTypedWriterOutput(
  evidences: readonly OpenCodeTurnEvidence[],
): OpenCodeTypedWriterOutput | undefined {
  return extractTypedWriterOutput(
    evidences.flatMap((evidence) => openCodeCommandEvidence(evidence)),
  );
}
