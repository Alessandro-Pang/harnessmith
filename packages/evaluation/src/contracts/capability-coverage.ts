import { type Capability, readCapabilityMatrix } from '../domain/capabilities.js';
import type { SuiteCaseResult } from '../suites/evidence/eval-suite-evidence.js';

function hasCurrentHostEvidence(capability: Capability, results: SuiteCaseResult[]): boolean {
  return capability.evidence.host.every((ref) =>
    results.some(
      (result) =>
        result.scenarioId === ref.caseId &&
        result.outcome === 'passed' &&
        typeof result.recordRef === 'string' &&
        typeof result.recordSha256 === 'string',
    ),
  );
}

/** Project declared capabilities onto the current suite's independently bound evidence. */
export function evaluateCapabilityCoverage(results: SuiteCaseResult[]) {
  const capabilities = readCapabilityMatrix().capabilities;
  const missing: string[] = [];
  const inconclusive: string[] = [];
  const unsupported: string[] = [];
  const covered: string[] = [];
  const notHostRequired: string[] = [];
  for (const capability of capabilities) {
    const id = capability.capabilityId;
    if (capability.status === 'missing') missing.push(id);
    else if (capability.status === 'unsupported') unsupported.push(id);
    else if (capability.status === 'not-host-required') {
      covered.push(id);
      notHostRequired.push(id);
    } else if (capability.status === 'inconclusive') inconclusive.push(id);
    else if (
      capability.requiredLayers.includes('host') &&
      !hasCurrentHostEvidence(capability, results)
    ) {
      inconclusive.push(id);
    } else covered.push(id);
  }
  return {
    required: capabilities.map((capability) => capability.capabilityId),
    covered,
    missing,
    inconclusive,
    unsupported,
    notHostRequired,
  };
}
