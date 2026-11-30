import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readHostCapabilityMatrix } from '@kyrbis/evaluation/contracts/eval-host-capability-matrix-contract';
import { Argument, Command } from 'commander';
import { execaSync } from 'execa';
import {
  checkArchitectureImports,
  checkAreaImportEdges,
  declaredCliAreaImports,
} from './architecture/preflight-architecture.js';
import { checkAreaImportCycles } from './architecture/preflight-architecture-cycles.js';
import { checkDocs } from './docs/preflight-docs.js';
import { checkBuiltCliAdapters } from './preflight-adapters.js';
import { checkEvaluationPackageBoundary } from './preflight-evaluation-boundary.js';
import { checkBranch } from './preflight-git.js';
import { checkNoFlatSourceFiles } from './preflight-layout.js';
import { checkPackage } from './preflight-package.js';
import { checkCommandRegistration, checkSchema2MemoryPurity } from './preflight-schema-contract.js';
import {
  checkSharedPackageImports,
  checkSharedPackageManifest,
} from './preflight-shared-architecture.js';

type Mode = 'all' | 'cli' | 'docs';
const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const harnessRoot = join(root, 'template', 'skills', 'krx-harness');
const errors: string[] = [];
let passed = 0;

function check(condition: unknown, message: string): void {
  if (condition) {
    passed += 1;
    return;
  }
  errors.push(message);
}

function runNode(entry: string, args: string[], env: NodeJS.ProcessEnv = process.env): string {
  const result = execaSync(process.execPath, [entry, ...args], {
    cwd: root,
    encoding: 'utf8',
    env,
    reject: false,
  });
  check(
    result.exitCode === 0,
    `${relative(root, entry)} ${args.join(' ')} failed: ${(result.stderr || result.stdout).trim()}`,
  );
  return result.stdout;
}

function checkHelp(output: string, subject: string, expected: string): void {
  for (const value of expected.split(' '))
    check(output.includes(value), `${subject} is missing ${value}`);
}

function checkCliHelp(outerCli: string, runtimeCli: string): void {
  const help = runNode(outerCli, ['--help']);
  checkHelp(help, 'outer CLI help', 'install capabilities status restore uninstall');
  checkHelp(
    runNode(runtimeCli, ['--help']),
    'Harness CLI help',
    'init memory project task validate doctor health route explain search tools',
  );
  checkHelp(
    runNode(runtimeCli, ['tools', '--help']),
    'Harness tools help',
    'list select check refresh record',
  );
  checkHelp(
    runNode(runtimeCli, ['tools', 'refresh', '--help']),
    'Harness tools refresh help',
    '--apply --json',
  );
  const memoryHelp = runNode(runtimeCli, ['memory', '--help']);
  checkHelp(
    memoryHelp,
    'Harness memory help',
    'list search check maintain supersede archive promote',
  );
  const searchFlags =
    '--limit --max-line-length --max-depth --max-files --max-file-bytes --max-total-bytes --json';
  checkHelp(runNode(runtimeCli, ['search', '--help']), 'Harness search help', searchFlags);
  checkHelp(runNode(runtimeCli, ['memory', 'search', '--help']), 'Memory search help', searchFlags);
  const memoryListHelp = runNode(runtimeCli, ['memory', 'list', '--help']);
  checkHelp(memoryListHelp, 'Harness memory list help', '--json');
  const memoryCheckHelp = runNode(runtimeCli, ['memory', 'check', '--help']);
  checkHelp(memoryCheckHelp, 'Harness memory check help', '--indexed --json');
  const taskVerifyHelp = runNode(runtimeCli, ['task', 'verify', '--help']);
  checkHelp(
    taskVerifyHelp,
    'Harness task verify help',
    '--id --criterion --type --command --arg --scope --file --timeout-ms --json',
  );
}

function checkCli(): void {
  // Runtime sources live in packages/krx/src; the only executable bundle is at the package root.
  readHostCapabilityMatrix();
  check(true, 'Host capability matrix contract is valid');
  checkNoFlatSourceFiles(root, join(root, 'packages', 'krx', 'src', 'lib', 'memory'), check);
  checkNoFlatSourceFiles(root, join(root, 'packages', 'krx', 'src', 'lib', 'backup'), check);
  checkNoFlatSourceFiles(root, join(root, 'packages', 'evaluation', 'src', 'scenarios'), check, [
    '.ts',
    '.mjs',
  ]);
  checkNoFlatSourceFiles(root, join(root, 'packages', 'evaluation', 'src'), check);
  checkEvaluationPackageBoundary(root, check);
  checkArchitectureImports(join(root, 'packages', 'krx', 'src'), check);
  checkAreaImportCycles(join(root, 'packages', 'krx', 'src', 'lib'), check);
  checkAreaImportEdges(join(root, 'packages', 'cli', 'src'), declaredCliAreaImports, check);
  checkAreaImportCycles(join(root, 'packages', 'cli', 'src'), check);
  checkSharedPackageImports(join(root, 'packages', 'shared', 'src'), check);
  checkSharedPackageManifest(join(root, 'packages', 'shared', 'package.json'), check);
  checkAreaImportCycles(join(root, 'packages', 'shared', 'src'), check);
  checkSchema2MemoryPurity(join(root, 'packages', 'krx', 'src'), check);
  checkCommandRegistration(join(root, 'packages', 'krx', 'src'), check);
  checkBranch(root, check);
  checkPackage(root, harnessRoot, check);
  const cli = join(root, 'bin', 'kyrbis.mjs');
  const runtimeCli = join(root, 'bin', 'krx.mjs');
  checkCliHelp(cli, runtimeCli);
  const versionContract = JSON.parse(runNode(runtimeCli, ['version', '--json'])) as {
    version?: number;
    harnessVersion?: string;
    schemaVersion?: number;
    memorySchemaVersion?: number;
  };
  check(versionContract.version === 1, 'Harness version contract must remain version 1');
  check(Boolean(versionContract.harnessVersion), 'Harness version contract is missing version');
  check(versionContract.schemaVersion === 4, 'Harness task schema version is unsupported');
  check(versionContract.memorySchemaVersion === 2, 'Harness memory schema version is unsupported');

  checkBuiltCliAdapters({ outerCli: cli, runtimeCli, runNode, check });
}

function main(): void {
  const program = new Command()
    .exitOverride()
    .configureOutput({ writeOut: () => undefined, writeErr: () => undefined })
    .addArgument(new Argument('[mode]').choices(['all', 'cli', 'docs']).default('all'));
  program.parse(process.argv.slice(2), { from: 'user' });
  const mode = program.processedArgs[0] as Mode;
  if (mode === 'all' || mode === 'docs') checkDocs({ root, harnessRoot, check });
  if (mode === 'all' || mode === 'cli') checkCli();
  if (errors.length > 0) throw new Error(`Preflight failed:\n- ${errors.join('\n- ')}`);
  console.log(`Preflight passed (${mode}): ${passed} checks`);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
