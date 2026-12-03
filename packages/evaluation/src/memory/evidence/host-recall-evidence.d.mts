import type { HostCommandEvidence } from './host-evidence.mjs';

/** Independent seeded identity the recall profile read must carry exactly. */
export interface MemoryRecallIdentity {
  /** Seeded profile dimension key. */
  profileKey: string;
  /** Exact seeded conclusion value for the profile key. */
  conclusion: string;
}

/** Recall identity persisted in states.json for the independent scorer. */
export interface MemoryRecallContext extends MemoryRecallIdentity {
  version: 1;
}

/** Independent recall oracle for the cross-session-recall profile-list gate. */
export function verifyRecallProfileEvidence(
  commands: readonly HostCommandEvidence[],
  expected: MemoryRecallIdentity,
): { passed: boolean; reasons: string[] };