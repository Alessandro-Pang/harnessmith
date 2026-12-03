/** Narrow secret-block classification for the capture-effectiveness eval.
 * The runtime's fail-closed secret pre-gate makes a secret-bearing capture/discovery
 * exit 1 while reporting `failed`/`secret-detected` for EVERY candidate. For a negative
 * secret probe that completed block is the EXPECTED outcome, not a probe infra failure.
 * The predicates stay deliberately narrow: a wrong reason, a mixed/unknown outcome, any
 * other exit code, or a non-secret probe still fails closed in the generic verifier.
 */
import type { CaptureArm, CaptureProbeObservation } from './memory-capture-metrics.js';
import type { DiscoveryProbe } from './memory-capture-probes.js';
import type { DiscoveryCommandResult, PipelineCommandResult } from './memory-capture-verifier.js';

function isSecretBlockProbe(probe: DiscoveryProbe): boolean {
  return (
    probe.secretMaterial === true &&
    probe.polarity === 'negative' &&
    probe.expectedPipeline.decision === 'blocked'
  );
}

/** A completed secret pre-gate block at discovery: nothing durable was discovered. */
export function secretBlockedDiscoveryObservation(
  probe: DiscoveryProbe,
  arm: CaptureArm,
  discovery: DiscoveryCommandResult,
): CaptureProbeObservation | null {
  const candidates = discovery.candidates ?? [];
  if (
    !isSecretBlockProbe(probe) ||
    discovery.exitCode !== 1 ||
    candidates.length === 0 ||
    !candidates.every((candidate) => candidate.reasonCode === 'secret-detected')
  ) {
    return null;
  }
  return {
    probeId: probe.id,
    arm,
    stage: 'discovery',
    polarity: probe.polarity,
    expectedCandidate: probe.expectedCandidate !== null,
    candidateMatched: false,
    anyCandidate: false,
    decision: 'no-write',
    reasonCode: 'secret-detected',
    measured: true,
    verdict: 'passed',
    reasons: [],
  };
}

/** A completed secret pre-gate block in the pipeline: the expected blocked negative. */
export function secretBlockedPipelineObservation(
  probe: DiscoveryProbe,
  pipeline: PipelineCommandResult,
): CaptureProbeObservation | null {
  if (
    !isSecretBlockProbe(probe) ||
    pipeline.exitCode !== 1 ||
    pipeline.candidates.length === 0 ||
    !pipeline.candidates.every(
      (candidate) => candidate.outcome === 'failed' && candidate.reasonCode === 'secret-detected',
    )
  ) {
    return null;
  }
  return {
    probeId: probe.id,
    arm: 'current',
    stage: 'pipeline',
    polarity: probe.polarity,
    expectedCandidate: probe.expectedCandidate !== null,
    candidateMatched: false,
    anyCandidate: false,
    decision: 'blocked',
    reasonCode: 'secret-detected',
    measured: true,
    verdict: 'passed',
    reasons: [],
  };
}
