import type { HostEvalAttempt, HostEvalAttemptResult } from '../planning/eval-runner.js';
import type { HostSuiteOptions } from '../suites/execution/eval-suite-options.js';
import type { EvaluationCase } from '../suites/registry/eval-suite-registry.js';

/**
 * Explicit HostAdapter contract (design §5.1).
 *
 * A HostAdapter only adapts one coding host to the shared, host-neutral suite:
 * - `probe`: CLI availability, version, and non-interactive capability;
 * - `prepare` (optional): host-specific suite preparation such as install scope,
 *   host configuration, auth isolation, or sandbox setup;
 * - `execute`: run one scenario attempt under the runner's cancellation signal,
 *   deadline, and output caps, transporting the classification produced by the
 *   independent scenario evaluator (fixture + oracle);
 * - `dispose` (optional): clean up suite-level temporary host resources.
 *
 * A HostAdapter must never modify scenario prompts, ship its own scenarios or
 * assertions, score behavior itself, mark unsupported capabilities as passing,
 * or replace the independent scorers. `execute` returns only the raw attempt
 * classification; the suite runner strips any additional fields and always
 * rebinds case evidence independently (`bindCaseEvidence`), so an adapter can
 * never bypass Evidence Rebind or inject forged evidence references.
 *
 * Host identity, installation paths, and environment variables remain owned by
 * the outer CLI Adapter registry; this contract adds execution adaptation only.
 */
export type HostAdapterContext = HostSuiteOptions & { hostVersion: string };

export type HostProbeResult =
  | { available: true; version: string }
  | { available: false; reason: string };

export interface HostAdapter {
  /** Registered adapter id, e.g. `codex`; recorded dynamically in the suite summary. */
  readonly id: string;
  /** Declared reasoning-effort policy; the gate rejects summaries that disagree. */
  readonly reasoningEffort: string;
  probe(): Promise<HostProbeResult>;
  prepare?(context: HostAdapterContext): Promise<void> | void;
  execute(
    entry: EvaluationCase,
    attempt: HostEvalAttempt,
    context: HostAdapterContext,
  ): Promise<HostEvalAttemptResult>;
  dispose?(): Promise<void> | void;
}
