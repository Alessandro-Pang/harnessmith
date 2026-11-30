import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { resolveHostAdapter } from '../../adapters/registry.js';
import {
  type HostSuiteOptions,
  validateHostSuiteOptions,
} from '../execution/eval-suite-options.js';
import { executeHostSuite } from '../execution/host-suite-executor.js';

export type { HostSuiteSummary } from '../execution/host-suite-executor.js';
export { executeHostSuite } from '../execution/host-suite-executor.js';

/** Shared bounded-execution options for every host suite CLI entry. */
export function addHostSuiteOptions(command: Command): Command {
  return command
    .requiredOption('--package-artifact <path>', 'exact candidate npm tarball')
    .requiredOption('--expected-package-sha256 <sha256>', 'authorized candidate digest')
    .requiredOption('--model <model>', 'exact host model')
    .option('--concurrency <count>', 'bounded scenario concurrency', '2')
    .option('--scenario-budget-ms <milliseconds>', 'hard per-scenario deadline', '900000')
    .option('--matrix-budget-ms <milliseconds>', 'hard matrix deadline', '3600000')
    .option('--max-output-bytes <bytes>', 'independent stdout/stderr cap', '1048576')
    .option(
      '--selection <mode>',
      'execution selection: full registry (default) or the adapter-declared core subset',
      'full',
    )
    .requiredOption('--output-dir <path>', 'new formal suite evidence directory');
}

function suiteOptionsFromRaw(raw: Record<string, string>): HostSuiteOptions {
  return validateHostSuiteOptions({
    ...raw,
    concurrency: raw.concurrency ?? '2',
    scenarioBudgetMs: raw.scenarioBudgetMs ?? '900000',
    matrixBudgetMs: raw.matrixBudgetMs ?? '3600000',
    maxOutputBytes: raw.maxOutputBytes ?? '1048576',
    selection: raw.selection ?? 'full',
  });
}

function program(): Command {
  return addHostSuiteOptions(
    new Command()
      .name('eval-host')
      .description(
        'Run the complete host-neutral evaluation suite through one registered HostAdapter',
      )
      .requiredOption('--host <adapter>', 'registered host adapter id (e.g. codex)'),
  ).action(async (raw: Record<string, string>) => {
    const hostId = raw.host;
    if (!hostId) throw new Error('--host is required');
    const adapter = resolveHostAdapter(hostId);
    const summary = await executeHostSuite(adapter, suiteOptionsFromRaw(raw));
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    if (summary.result !== 'passed') process.exitCode = 1;
  });
}

/** Remove the extra separator pnpm forwards for `pnpm run eval:host -- ...`. */
export function normalizeHostSuiteArgs(args: string[]): string[] {
  return args[0] === '--' && args[1]?.startsWith('--') ? args.slice(1) : args;
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  program()
    .parseAsync(normalizeHostSuiteArgs(process.argv.slice(2)), { from: 'user' })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
