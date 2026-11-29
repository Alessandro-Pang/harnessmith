/** Deterministic capture-effectiveness runner (T02-13).
 * Runs the frozen probe corpus against the current implementation and, when an
 * independent baseline bundle is provided, against the old implementation.
 * Records real argv/exit codes/output digests; Host behavior stays not-measured.
 */

import {
  type ArmContext,
  type CapturedCommand,
  createArmContext,
  exec,
  type PipelineResult,
  payloadFile,
  sha256,
} from './memory-capture-arm.js';
import { runDiscoveryProbes, runEligibilityProbes } from './memory-capture-discovery.js';
import type { CliExecutor } from './memory-capture-executor.js';
import {
  type CaptureArmMetrics,
  type CaptureComparison,
  type CaptureGate,
  type CaptureProbeObservation,
  calculateCaptureArmMetrics,
  captureEffectivenessGate,
  compareCaptureArms,
} from './memory-capture-metrics.js';
import { type CaptureProbeCorpus, loadCaptureProbes } from './memory-capture-probes.js';
import { type PostWriteState, verifyPipelineObservation } from './memory-capture-verifier.js';
import { verifyPostWriteState, verifySharedObservation } from './memory-capture-write-verifier.js';

interface ArmProvenance {
  executor: 'source-cli' | 'bundle-cli';
  status: 'measured' | 'not-measured';
  reason?: string;
  snapshotPath?: string;
  head?: string;
  dirty?: boolean;
  bundleSha256?: string;
}

export interface CaptureEffectivenessReport {
  schemaVersion: 1;
  recordType: 'capture-effectiveness';
  generatedAt: string;
  nodeVersion: string;
  corpus: { path: string; sha256: string };
  arms: { current: ArmProvenance; baseline: ArmProvenance };
  observations: CaptureProbeObservation[];
  metrics: CaptureComparison;
  gate: CaptureGate;
  hostBehavior: { status: 'not-measured'; reason: string };
  commands: CapturedCommand[];
}

export interface CaptureEvalOptions {
  repositoryRoot: string;
  workRoot: string;
  currentExecutor: CliExecutor;
  currentProvenance?: Partial<ArmProvenance>;
  baselineExecutor?: CliExecutor | null;
  baselineProvenance?: Partial<ArmProvenance>;
  corpus?: CaptureProbeCorpus;
}

function postWriteFor(
  target: 'profile' | 'document' | 'proposal',
  check: Record<string, unknown> | null,
  status: Record<string, unknown> | null,
  expectedProfileDimensions?: number,
): PostWriteState {
  return verifyPostWriteState({
    target,
    check: check as Parameters<typeof verifyPostWriteState>[0]['check'],
    status: status as Parameters<typeof verifyPostWriteState>[0]['status'],
    ...(expectedProfileDimensions === undefined ? {} : { expectedProfileDimensions }),
  });
}

/** Pipeline observations bound to independent post-write check/Core state. */
function pipelineObservations(
  current: ArmContext,
  corpus: CaptureProbeCorpus,
  pipelineResults: Map<string, PipelineResult>,
): CaptureProbeObservation[] {
  const projectCheck = exec(current, ['memory', 'check', current.repo, '--json']).json;
  const projectStatus = exec(current, ['memory', 'status', current.repo, '--json']).json;
  const globalCheck = exec(current, ['memory', 'check', 'global', '--json']).json;
  const globalStatus = exec(current, ['memory', 'status', 'global', '--json']).json;
  const profileWrites = corpus.discoveryProbes.filter(
    (probe) =>
      probe.expectedPipeline.decision === 'write' && probe.expectedCandidate?.kind === 'profile',
  ).length;
  return corpus.discoveryProbes.map((probe) => {
    const reachability = probe.reachability;
    const postWrite =
      reachability === undefined
        ? null
        : postWriteFor(
            reachability.target,
            reachability.scope === 'global' ? globalCheck : projectCheck,
            reachability.scope === 'global' ? globalStatus : projectStatus,
            reachability.target === 'profile' ? profileWrites : undefined,
          );
    return verifyPipelineObservation({
      probe,
      pipeline: pipelineResults.get(probe.id) ?? null,
      postWrite,
    });
  });
}

/** Explicit global shared writer: created once, idempotent on repeat, Core-routed. */
function sharedObservations(
  current: ArmContext,
  corpus: CaptureProbeCorpus,
): CaptureProbeObservation[] {
  const observations: CaptureProbeObservation[] = [];
  for (const probe of corpus.sharedProbes) {
    const payload = payloadFile(current, `shared-${probe.id}`, probe.payload);
    const first = exec(current, ['memory', 'shared-write', '--payload-file', payload, '--json']);
    const sharedCheck = exec(current, ['memory', 'check', 'global', '--json']).json;
    const sharedStatus = exec(current, ['memory', 'status', 'global', '--json']).json;
    observations.push(
      verifySharedObservation({
        probe,
        duplicate: false,
        result:
          first.json === null
            ? null
            : {
                exitCode: first.command.exitCode,
                ...(typeof first.json.action === 'string' ? { action: first.json.action } : {}),
                ...(typeof first.json.namespace === 'string'
                  ? { namespace: first.json.namespace }
                  : {}),
                ...(typeof first.json.disclosure === 'string'
                  ? { disclosure: first.json.disclosure }
                  : {}),
              },
        postWrite: postWriteFor('document', sharedCheck, sharedStatus),
      }),
    );
    const second = exec(current, ['memory', 'shared-write', '--payload-file', payload, '--json']);
    observations.push(
      verifySharedObservation({
        probe,
        duplicate: true,
        result:
          second.json === null
            ? null
            : {
                exitCode: second.command.exitCode,
                ...(typeof second.json.action === 'string' ? { action: second.json.action } : {}),
              },
        postWrite: null,
      }),
    );
  }
  return observations;
}

export function runCaptureEffectivenessEval(
  options: CaptureEvalOptions,
): CaptureEffectivenessReport {
  const corpus = options.corpus ?? loadCaptureProbes(options.repositoryRoot);
  const current = createArmContext('current', options.currentExecutor, options.workRoot);
  exec(current, ['memory', 'storage-init', 'global', '--json']);
  exec(current, ['memory', 'storage-init', current.repo, '--json']);
  const discovery = runDiscoveryProbes(current, corpus, true);
  const observations: CaptureProbeObservation[] = [
    ...discovery.observations,
    ...runEligibilityProbes(current, corpus),
    ...pipelineObservations(current, corpus, discovery.pipelineResults),
    ...sharedObservations(current, corpus),
  ];
  const commands: CapturedCommand[] = [...current.commands];

  // Baseline arm: discovery + eligibility only; the old fixed capture path did
  // not exist, so baseline write reachability stays not-measured by design.
  let baselineMetrics: CaptureArmMetrics | null = null;
  const baselineMeasured =
    options.baselineExecutor !== undefined && options.baselineExecutor !== null;
  if (baselineMeasured && options.baselineExecutor) {
    const baseline = createArmContext('baseline', options.baselineExecutor, options.workRoot);
    const baselineObservations = [
      ...runDiscoveryProbes(baseline, corpus, false).observations,
      ...runEligibilityProbes(baseline, corpus),
    ];
    baselineMetrics = calculateCaptureArmMetrics(baselineObservations);
    observations.push(...baselineObservations);
    commands.push(...baseline.commands);
  }

  const currentMetrics = calculateCaptureArmMetrics(
    observations.filter((observation) => observation.arm === 'current'),
  );
  const gate = captureEffectivenessGate(currentMetrics, observations);
  const baselineProvenance: ArmProvenance = baselineMeasured
    ? {
        executor: options.baselineExecutor?.kind ?? 'bundle-cli',
        status: 'measured',
        ...options.baselineProvenance,
      }
    : {
        executor: 'bundle-cli',
        status: 'not-measured',
        reason: 'no independent baseline bundle was provided',
        ...options.baselineProvenance,
      };
  return {
    schemaVersion: 1,
    recordType: 'capture-effectiveness',
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    corpus: {
      path: 'packages/evaluation/catalog/memory/capture-probes.v1.json',
      sha256: sha256(JSON.stringify(corpus)),
    },
    arms: {
      current: {
        executor: options.currentExecutor.kind,
        status: 'measured',
        ...options.currentProvenance,
      },
      baseline: baselineProvenance,
    },
    observations,
    metrics: compareCaptureArms(currentMetrics, baselineMetrics),
    gate,
    hostBehavior: {
      status: 'not-measured',
      reason: 'no real Host turn-end capture run is recorded; deterministic CLI evidence only',
    },
    commands,
  };
}
