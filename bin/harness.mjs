#!/usr/bin/env node

import { machineErrorReport } from '../dist/shared/errors.js';

const runtimeUrl = new URL('../dist/harness.mjs', import.meta.url).href;
const args = process.argv.slice(2);
const jsonRequested = args.includes('--json');
const io = jsonRequested ? { log: console.log, error: () => {} } : console;

try {
  const runCli =
    /** @type {(args: string[], options: { io: Console | { log: typeof console.log; error: () => void } }) => number} */ (
      (await import(runtimeUrl)).runCli
    );
  process.exitCode = runCli(args, { io });
} catch (error) {
  const report = machineErrorReport(error);
  const commandError = /** @type {Error & { commanderHandled?: boolean }} */ (error);
  if (jsonRequested) console.error(JSON.stringify(report));
  else if (!commandError.commanderHandled) console.error(`ERROR ${report.error.message}`);
  process.exitCode = report.error.exitCode;
}
