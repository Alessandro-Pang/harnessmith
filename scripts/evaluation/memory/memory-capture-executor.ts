/** CLI executors for the deterministic capture-effectiveness eval (T02-13).
 * The source executor drives the real in-process Runtime CLI (runCli) from the
 * current working tree; the bundle executor drives a frozen krx bundle (e.g. the
 * HEAD baseline snapshot) as a subprocess. Both return real exit codes/output.
 */
import { spawnSync } from 'node:child_process';
import { machineErrorReport } from '../../../packages/cli/src/shared/errors.js';
import { runCli } from '../../../packages/krx/src/cli.js';
import { createRuntime } from '../../../packages/krx/src/runtime.js';

interface CliRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CliExecutor {
  readonly kind: 'source-cli' | 'bundle-cli';
  run(argv: string[], env: NodeJS.ProcessEnv): CliRunResult;
}

/** Current working-tree CLI: commander registration + command handlers, isolated runtime. */
export function createSourceCliExecutor(): CliExecutor {
  return {
    kind: 'source-cli',
    run(argv, env) {
      const logs: string[] = [];
      const errors: string[] = [];
      const io = {
        log: (message: unknown = '') => logs.push(String(message)),
        error: (message: unknown = '') => errors.push(String(message)),
      };
      try {
        const exitCode = runCli(argv, { runtime: createRuntime(env), io });
        return { exitCode, stdout: logs.join('\n'), stderr: errors.join('\n') };
      } catch (error) {
        const report = machineErrorReport(error);
        return {
          exitCode: report.error.exitCode,
          stdout: logs.join('\n'),
          stderr: [errors.join('\n'), JSON.stringify(report)].filter(Boolean).join('\n'),
        };
      }
    },
  };
}

/** Frozen bundle CLI subprocess; used for the independent HEAD baseline arm. */
export function createBundleCliExecutor(binPath: string, timeoutMs = 30_000): CliExecutor {
  return {
    kind: 'bundle-cli',
    run(argv, env) {
      const result = spawnSync(process.execPath, [binPath, ...argv], {
        env,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 1_048_576,
      });
      if (result.error !== undefined || result.status === null) {
        return {
          exitCode: 70,
          stdout: result.stdout ?? '',
          stderr: String(result.error ?? result.signal ?? 'bundle process did not exit'),
        };
      }
      return { exitCode: result.status, stdout: result.stdout, stderr: result.stderr };
    },
  };
}
