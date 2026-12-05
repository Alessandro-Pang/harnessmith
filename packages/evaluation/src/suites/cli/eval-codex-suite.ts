import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { resolveHostAdapter } from '../../adapters/registry.js';
import {
  type HostSuiteOptions,
  validateHostSuiteOptions,
  validateHostSuiteTrials,
} from '../execution/eval-suite-options.js';
import { runHostSuiteTrials } from '../execution/host-suite-trials.js';
import {
  addHostSuiteOptions,
  executeHostSuite,
  type HostSuiteSummary,
  normalizeHostSuiteArgs,
} from './eval-host-suite.js';

/**
 * Compatibility entry for `eval:codex`: the Codex host binding of the generic
 * host-neutral suite (`eval:host --host codex`). Scenario registry, evidence
 * rebind, coverage, summary, and gate are shared; only the adapter differs.
 */
export function executeCodexSuite(options: HostSuiteOptions): Promise<HostSuiteSummary> {
  return executeHostSuite(resolveHostAdapter('codex'), options);
}

function program(): Command {
  return addHostSuiteOptions(
    new Command()
      .name('eval-codex')
      .description('Run the complete deterministic and real Host Codex evaluation suite'),
  ).action(async (raw: Record<string, string>) => {
    const trials = validateHostSuiteTrials(raw.trials);
    const options = validateHostSuiteOptions({
      ...raw,
      concurrency: raw.concurrency ?? '2',
      scenarioBudgetMs: raw.scenarioBudgetMs ?? '900000',
      matrixBudgetMs: raw.matrixBudgetMs ?? '3600000',
      maxOutputBytes: raw.maxOutputBytes ?? '1048576',
    });
    if (trials === 1) {
      const summary = await executeCodexSuite(options);
      process.stdout.write(`${JSON.stringify(summary)}\n`);
      if (summary.result !== 'passed') process.exitCode = 1;
      return;
    }
    const report = await runHostSuiteTrials(resolveHostAdapter('codex'), options, trials);
    process.stdout.write(`${JSON.stringify(report)}\n`);
    if (report.result !== 'passed') process.exitCode = 1;
  });
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  program()
    .parseAsync(normalizeHostSuiteArgs(process.argv.slice(2)), { from: 'user' })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
