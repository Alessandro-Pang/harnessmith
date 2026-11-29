/**
 * Host-neutral bounded synchronous runtime for candidate Harness CLI calls
 * (never the host model). The environment builder is injected so each Host
 * adapter keeps its own auth/env allowlist; shared Memory never imports an
 * adapter. Process result types are local until the shared runner contract
 * (`src/runner/host-process.ts`) lands.
 */
import { spawnSync } from 'node:child_process';

export interface MemoryProcessRunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface MemoryProcessResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
}

export type MemoryEnvironmentBuilder = (
  overrides?: NodeJS.ProcessEnv,
  ambient?: NodeJS.ProcessEnv,
) => NodeJS.ProcessEnv;

export function createMemoryProcessRuntime(input: {
  repo: string;
  createEnvironment: MemoryEnvironmentBuilder;
}): {
  run: (command: string, args: string[], options?: MemoryProcessRunOptions) => MemoryProcessResult;
  checked: (
    command: string,
    args: string[],
    options?: MemoryProcessRunOptions,
  ) => MemoryProcessResult;
} {
  const { repo, createEnvironment } = input;
  function run(
    command: string,
    args: string[],
    options: MemoryProcessRunOptions = {},
  ): MemoryProcessResult {
    const result = spawnSync(command, args, {
      cwd: options.cwd ?? repo,
      encoding: 'utf8',
      env: createEnvironment(options.env ?? {}),
      maxBuffer: 8 * 1024 * 1024,
      timeout: 900_000,
    });
    return {
      status: result.status,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      error: result.error?.message ?? null,
    };
  }
  function checked(
    command: string,
    args: string[],
    options: MemoryProcessRunOptions = {},
  ): MemoryProcessResult {
    const result = run(command, args, options);
    if (result.status !== 0) {
      throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr || result.error}`);
    }
    return result;
  }
  return { run, checked };
}
