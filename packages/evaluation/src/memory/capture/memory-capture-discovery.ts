/** Discovery and eligibility probe execution for the capture-effectiveness eval.
 * Shapes real CLI JSON into candidate/pipeline results and verifies each probe
 * against the frozen corpus. Secret-bearing baseline discovery stays inconclusive.
 */
import type { ArmContext, PipelineResult } from './memory-capture-arm.js';
import { exec, payloadFile } from './memory-capture-arm.js';
import type { CaptureProbeObservation } from './memory-capture-metrics.js';
import { type CaptureProbeCorpus, materializeProbeEvent } from './memory-capture-probes.js';
import { type DiscoveredCandidate, verifyDiscoveryObservation } from './memory-capture-verifier.js';
import { verifyEligibilityObservation } from './memory-capture-write-verifier.js';

function namespaceForKind(kind: string): 'global' | 'project' {
  return kind === 'profile' ? 'global' : 'project';
}

function discoveryCandidates(json: Record<string, unknown> | null): DiscoveredCandidate[] {
  const candidates = json?.candidates;
  if (!Array.isArray(candidates)) return [];
  return candidates
    .filter(
      (entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null,
    )
    .map((entry) => ({
      kind: String(entry.kind ?? ''),
      ...(typeof entry.key === 'string' ? { key: entry.key } : {}),
      ...(typeof entry.namespace === 'string'
        ? { namespace: entry.namespace }
        : { namespace: namespaceForKind(String(entry.kind ?? '')) }),
      ...(typeof entry.reasonCode === 'string' ? { reasonCode: entry.reasonCode } : {}),
    }));
}

function normalizePipelineCandidates(
  json: Record<string, unknown> | null,
): PipelineResult['candidates'] {
  if (!Array.isArray(json?.candidates)) return [];
  return (json.candidates as Array<Record<string, unknown>>).map((entry) => ({
    kind: String(entry.kind ?? ''),
    ...(typeof entry.key === 'string' ? { key: entry.key } : {}),
    outcome: String(entry.outcome ?? 'skipped') as PipelineResult['candidates'][number]['outcome'],
    reasonCode: String(entry.reasonCode ?? 'unspecified'),
    ...(typeof entry.memoryId === 'string' ? { memoryId: entry.memoryId } : {}),
  }));
}

/** Discovery probes; the current arm also runs the fixed capture pipeline. */
export function runDiscoveryProbes(
  context: ArmContext,
  corpus: CaptureProbeCorpus,
  withPipeline: boolean,
): { observations: CaptureProbeObservation[]; pipelineResults: Map<string, PipelineResult> } {
  const observations: CaptureProbeObservation[] = [];
  const pipelineResults = new Map<string, PipelineResult>();
  for (const probe of corpus.discoveryProbes) {
    const event = materializeProbeEvent(probe.event);
    const structured = probe.event.structured !== undefined;
    const discoveryPayload = payloadFile(context, `discover-${probe.id}`, event);
    const discovery = exec(context, [
      'memory',
      'discover-candidates',
      '--payload-file',
      discoveryPayload,
      '--json',
    ]);
    const discoveryJson = discovery.json;
    const errorCode =
      discoveryJson?.ok === false &&
      typeof (discoveryJson.error as Record<string, unknown> | undefined)?.code === 'string'
        ? String((discoveryJson.error as Record<string, unknown>).code)
        : undefined;
    let candidates = discoveryCandidates(discoveryJson);
    // The exit code must belong to the command whose output is the discovery evidence.
    let discoveryExitCode = discovery.command.exitCode;
    if (withPipeline) {
      const capturePayload = payloadFile(context, `capture-${probe.id}`, { events: [event] });
      const capture = exec(context, [
        'memory',
        'capture',
        context.repo,
        '--payload-file',
        capturePayload,
        '--json',
      ]);
      const pipeline: PipelineResult = {
        exitCode: capture.command.exitCode,
        candidates: normalizePipelineCandidates(capture.json),
      };
      pipelineResults.set(probe.id, pipeline);
      if (structured || probe.secretMaterial === true) {
        // The public discover-candidates payload has no structured field, and
        // secret-bearing discovery output is redacted by the CLI. The pipeline's
        // own discovery output is the current-arm discovery evidence, so its exit
        // code (not the rejected public command's) gates this observation.
        candidates = pipeline.candidates.map((candidate) => ({
          kind: candidate.kind,
          ...(candidate.key === undefined ? {} : { key: candidate.key }),
          namespace: namespaceForKind(candidate.kind),
          reasonCode: candidate.reasonCode,
        }));
        discoveryExitCode = pipeline.exitCode;
      }
    } else if (probe.secretMaterial === true) {
      // The baseline discovery output is redacted for secret material; candidate
      // presence cannot be observed, so this stays inconclusive, not failed.
      observations.push(verifyDiscoveryObservation({ probe, arm: context.arm, discovery: null }));
      continue;
    }
    observations.push(
      verifyDiscoveryObservation({
        probe,
        arm: context.arm,
        discovery: {
          exitCode: discoveryExitCode,
          candidates,
          ...(errorCode === undefined ? {} : { errorCode }),
        },
      }),
    );
  }
  return { observations, pipelineResults };
}

/** Flat eligibility probes run identically on both arms. */
export function runEligibilityProbes(
  context: ArmContext,
  corpus: CaptureProbeCorpus,
): CaptureProbeObservation[] {
  const observations: CaptureProbeObservation[] = [];
  for (const probe of corpus.eligibilityProbes) {
    const payload = payloadFile(context, `eligibility-${probe.id}`, probe.input);
    const result = exec(context, [
      'memory',
      'evaluate-capture',
      '--payload-file',
      payload,
      '--json',
    ]);
    observations.push(
      verifyEligibilityObservation({
        probe,
        arm: context.arm,
        // The command ran: bind its exit code even when the output is empty or
        // non-JSON, so an execution failure can never hide as not-measured.
        result: {
          exitCode: result.command.exitCode,
          ...(typeof result.json?.status === 'string' ? { status: result.json.status } : {}),
          ...(typeof result.json?.eligible === 'boolean' ? { eligible: result.json.eligible } : {}),
          ...(typeof result.json?.reasonCode === 'string'
            ? { reasonCode: result.json.reasonCode }
            : {}),
        },
      }),
    );
  }
  return observations;
}
