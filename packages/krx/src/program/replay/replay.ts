import { readSync } from 'node:fs';
import type { Command } from 'commander';
import {
  hostSignalCommand,
  hostSignalExitCode,
  verifySignalReplay,
} from '../../commands/replay/host-signal.js';
import { verifyReplay } from '../../commands/replay/replay.js';
import type { Io, Runtime } from '../../types.js';
import type { CommandRunner } from '../types.js';

export function registerReplayCommands(program: Command, io: Io, run: CommandRunner): void {
  const replay = program.command('replay').description('verify host-signal replay evidence');
  replay
    .command('verify')
    .description('classify a new mutation or identical replay without mutating state')
    .requiredOption('--payload-file <path>', 'bounded JSON replay evidence')
    .option('--json', 'write a machine-readable replay report')
    .action(
      run((options: { payloadFile: string; json?: boolean }) => {
        const report = verifyReplay(options.payloadFile, options, io);
        return report.result === 'inconclusive' ? 2 : 0;
      }),
    );
  replay
    .command('signal')
    .description('classify a host signal replay by path/command/digest identity without mutating')
    .requiredOption('--payload-file <path>', 'bounded JSON signal replay identity evidence')
    .option('--json', 'write a machine-readable signal replay report')
    .action(
      run((options: { payloadFile: string; json?: boolean }) => {
        const report = verifySignalReplay(options.payloadFile, options, io);
        return report.result === 'inconclusive' ? 2 : 0;
      }),
    );
}

/**
 * Host signal intake (WP6). `--stdin` accepts only the verified managed Codex
 * PreCompact/SessionEnd payloads; the receipt path is deterministic and fast,
 * never a model call. Real Codex delivery stays not-measured until a real host
 * run produces evidence.
 */
export function registerHostSignalCommands(
  program: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  const host = program.command('host').description('deterministic host signal intake');
  host
    .command('signal <scope>')
    .description(
      'persist a minimal signal receipt, freeze a checkpoint, then advance the cursor last',
    )
    .option('--payload-file <path>', 'bounded JSON signal envelope')
    .option('--stdin', 'read the exact managed Codex hook JSON from stdin')
    .option('--command-exact <line>', 'exact delivering command recorded in the receipt')
    .option('--supplement-file <path>', 'optional model supplement committed via the typed writer')
    .option('--json', 'write a machine-readable signal result')
    .action(
      run(
        (
          scope: string,
          options: {
            payloadFile?: string;
            stdin?: boolean;
            commandExact?: string;
            supplementFile?: string;
            json?: boolean;
          },
        ) => {
          const stdin = options.stdin ? readStdin() : undefined;
          const result = hostSignalCommand(
            runtime,
            scope,
            {
              ...(options.payloadFile === undefined ? {} : { payloadFile: options.payloadFile }),
              ...(stdin === undefined ? {} : { stdin }),
              ...(options.commandExact === undefined ? {} : { commandExact: options.commandExact }),
              ...(options.supplementFile === undefined
                ? {}
                : { supplementFile: options.supplementFile }),
              ...(options.json === undefined ? {} : { json: options.json }),
            },
            io,
          );
          return hostSignalExitCode(result);
        },
      ),
    );
}

function readStdin(): string {
  // Synchronous bounded read: hook receipts must stay fast and deterministic.
  const chunks: Buffer[] = [];
  const buffer = Buffer.alloc(64 * 1024);
  let total = 0;
  for (;;) {
    const bytes = readSync(0, buffer, 0, buffer.length, null);
    if (bytes === 0) break;
    total += bytes;
    if (total > 256 * 1024) throw new Error('Host signal stdin exceeds the 256 KiB budget');
    chunks.push(Buffer.from(buffer.subarray(0, bytes)));
  }
  return Buffer.concat(chunks).toString('utf8');
}
