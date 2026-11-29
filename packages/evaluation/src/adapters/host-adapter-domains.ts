/**
 * Per-adapter source domains for the split evaluator fingerprint (design §9.2).
 *
 * Only concrete Host execution adaptation belongs here. Shared Scenario,
 * Memory, Reasoning, Judge, Runner, and Suite contracts remain in the shared
 * evaluator digest, so changing one Host never invalidates another Host's
 * adapter evidence or silently rewrites the shared contract.
 */
export const HOST_ADAPTER_SOURCE_DOMAINS: Readonly<Record<string, readonly string[]>> = {
  codex: ['src/adapters/codex'],
  'claude-code': ['src/adapters/claude'],
  opencode: ['src/adapters/opencode'],
};

export function hostAdapterSourceDomains(adapterId: string): readonly string[] {
  const domains = HOST_ADAPTER_SOURCE_DOMAINS[adapterId];
  if (!domains || domains.length === 0)
    throw new Error(`Unknown host adapter source domain: ${adapterId}`);
  return domains;
}
