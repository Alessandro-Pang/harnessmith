/** Deterministic capture-effectiveness runner (T02-13).
 * Runs the frozen probe corpus against the current implementation and, when an
 * independent baseline bundle is provided, against the old implementation.
 * Records real argv/exit codes/output digests; Host behavior stays not-measured.
 */

import { type CapturedCommand, createArmContext, exec, sha256 } from './memory-capture-arm.js';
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
import {
  activationObservations,
  pipelineObservations,
  sharedObservations,
} from './memory-capture-observations.js';
import { type CaptureProbeCorpus, loadCaptureProbes } from './memory-capture-probes.js';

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
    ...activationObservations(current, corpus, discovery.pipelineResults),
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
