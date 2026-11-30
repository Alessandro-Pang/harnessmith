import { isCoreMemoryCase } from '../../memory/catalog/memory-core-scenarios.js';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import { attemptDirectory } from '../../suites/evidence/eval-suite-evidence.js';
import type { HostAdapter, HostProbeResult } from '../host-adapter.js';
import { probeOpenCodeCli } from './opencode-probe.js';
import { executeOpenCodeMemoryCase } from './opencode-scenario.mjs';
import type { RunOpenCodeProcess } from './opencode-transport.js';

export interface OpenCodeAdapterDeps {
  /** Injectable real-process transport; tests never call the OpenCode model. */
  runProcess?: RunOpenCodeProcess;
  /** Injectable probe; the default only runs `opencode --version` and `run --help`. */
  probe?: () => Promise<HostProbeResult>;
}

/**
 * OpenCode HostAdapter. Executes only the shared declared Core memory subset
 * through official `opencode run --standalone --format json` turns with an exact
 * catalog prompt, explicit session resume, and XDG-isolated fixture state;
 * `--auto` is never used. Scenario prompts, fixtures, records, and oracles come
 * from the shared Memory pipeline, never from this adapter.
 *
 * The suite owns unsupported-case classification (`evaluator-inconclusive`);
 * the defensive branch below keeps direct adapter use fail-closed as well.
 */
export function createOpenCodeAdapter(deps: OpenCodeAdapterDeps = {}): HostAdapter {
  return {
    id: 'opencode',
    // Declared effort policy. The probed v2.3.2 run contract exposes no effort
    // flag, so the policy is declared for the suite identity, not host-enforced.
    reasoningEffort: 'medium',
    probe: deps.probe ?? probeOpenCodeCli,
    execute: async (entry, attempt, context) => {
      if (!isCoreMemoryCase(entry)) {
        return { outcome: 'evaluator-inconclusive', termination: 'semantic-review-required' };
      }
      return executeOpenCodeMemoryCase({
        scenarioId: entry.sourceId,
        variant: entry.promptVariant ?? 0,
        repository: repositoryRoot,
        candidate: context.packageArtifact,
        expectedPackageSha256: context.expectedPackageSha256,
        outputRoot: attemptDirectory(context.outputDir, entry, attempt.attempt),
        model: context.model,
        hostVersion: context.hostVersion,
        deadlineMs: attempt.deadlineMs,
        scenarioBudgetMs: context.scenarioBudgetMs,
        maxOutputBytes: context.maxOutputBytes,
        signal: attempt.signal,
        ...(deps.runProcess ? { runProcess: deps.runProcess } : {}),
      });
    },
  };
}
