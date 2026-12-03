import type { HostCommandEvidence } from './host-evidence.mjs';

/**
 * Frozen per-scenario capture outcome contract. Returns a failure reason, or null
 * when the scenario has no contract or every gate (including the idempotent
 * follow-up-turn requirement) is satisfied.
 */
export function captureOutcomeFailureReason(
  scenario: { id?: string },
  matching: readonly HostCommandEvidence[],
): string | null;
