import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { loadValueContract } from './contract/value-contract.js';
import { armCapabilities } from './execution/value-arms.js';
import { planValueTrials } from './execution/value-plan.js';
import {
  executeValueReport,
  executeValueRun,
  type ValueReportOptions,
  type ValueRunOptions,
} from './execution/value-run.js';

export function valueDigestPayload() {
  const contract = loadValueContract();
  return {
    corpusId: contract.corpus.corpusId,
    corpusDigest: contract.corpusDigest,
    evaluatorContractSha256: contract.evaluatorContractSha256,
    freeze: contract.corpus.freeze,
    cellDigests: Object.fromEntries(contract.cellDigests),
  };
}

export function valuePlanPayload() {
  const contract = loadValueContract();
  return {
    trials: planValueTrials(contract.corpus),
    capabilities: Object.fromEntries(
      contract.corpus.arms.map((arm) => [arm.id, armCapabilities(arm)]),
    ),
    suiteBudgetMs: contract.corpus.budgetPolicy.suiteBudgetMs,
  };
}

function artifactOptions(command: Command): Command {
  return command
    .requiredOption(
      '--baseline-artifact <path>',
      'independent frozen baseline npm tarball (absolute)',
    )
    .requiredOption('--baseline-sha256 <sha256>', 'authorized baseline digest')
    .requiredOption('--candidate-artifact <path>', 'exact final candidate npm tarball (absolute)')
    .requiredOption('--candidate-sha256 <sha256>', 'authorized candidate digest')
    .requiredOption('--model <model>', 'exact Codex model');
}

export function valueCliProgram(): Command {
  const root = new Command()
    .name('eval-value')
    .description('Four-arm value contrast execution and reporting (T00-02/T08-04)');
  root
    .command('digest')
    .description('Print the frozen value contract digests')
    .action(() => {
      process.stdout.write(`${JSON.stringify(valueDigestPayload(), null, 2)}\n`);
    });
  root
    .command('plan')
    .description('Expand the arm×cell trial plan with matched budgets')
    .action(() => {
      process.stdout.write(`${JSON.stringify(valuePlanPayload(), null, 2)}\n`);
    });
  artifactOptions(
    root.command('run').description('Run all four arms; not-measured without a real Host'),
  )
    .requiredOption('--output-dir <path>', 'fresh absolute evidence directory')
    .option('--concurrency <count>', 'bounded trial concurrency', '2')
    .action(async (raw: Record<string, string>) => {
      const { report } = await executeValueRun({
        ...raw,
        concurrency: Number(raw.concurrency ?? '2'),
      } as unknown as ValueRunOptions);
      process.stdout.write(`${JSON.stringify(report)}\n`);
      if (report.result !== 'measured' || report.negativeTransfer.status === 'detected')
        process.exitCode = 1;
    });
  artifactOptions(root.command('report').description('Rebuild the report from saved trial records'))
    .requiredOption('--runs-dir <path>', 'absolute directory containing trials/')
    .action((raw: Record<string, string>) => {
      const report = executeValueReport(raw as unknown as ValueReportOptions);
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      if (report.result !== 'measured') process.exitCode = 1;
    });
  return root;
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  valueCliProgram()
    .parseAsync()
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
