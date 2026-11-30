import type { MemoryAction } from '../../memory/catalog/memory-catalog.js';
import {
  extractTypedWriterOutput,
  type HostCommandEvidence,
} from '../../memory/evidence/host-evidence.mjs';
import type { ClaudeTurnEvidence } from './claude-normalize.js';

export interface ClaudeTypedWriterOutput {
  action: MemoryAction;
  reasonCode: string;
}

/**
 * Normalize Claude Bash tool actions into host-neutral command evidence. Claude
 * exposes no exit code; a completed non-error tool result is the completion proof.
 */
export function claudeCommandEvidence(
  evidence: ClaudeTurnEvidence | undefined,
): HostCommandEvidence[] {
  if (!evidence) return [];
  return evidence.toolActions
    .filter((action) => action.tool === 'Bash' && action.target !== undefined)
    .map((action) => ({
      command: action.target ?? '',
      output: action.resultText ?? '',
      turnCompleted: evidence.completed,
      toolCompleted: action.outcome === 'completed',
      exitCode: null,
    }));
}

/**
 * Last typed Memory writer result observed in tool results, never in the final
 * reply. Delegates to the shared host-neutral extraction so every host enforces
 * the same completed-turn/completed-tool/typed-command rules.
 */
export function extractClaudeTypedWriterOutput(
  evidences: readonly ClaudeTurnEvidence[],
): ClaudeTypedWriterOutput | undefined {
  return extractTypedWriterOutput(evidences.flatMap((evidence) => claudeCommandEvidence(evidence)));
}
