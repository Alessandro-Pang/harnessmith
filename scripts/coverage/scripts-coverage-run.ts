import { spawn } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import lockfile from 'proper-lockfile';
import {
  planStages,
  RUN_TEMP_PREFIX,
  type StagePlan,
  staleTempDirectories,
  withRunIsolation,
} from './scripts-coverage-plan.js';

export const PIPELINE_LOCK_NAME = 'scripts-coverage.lock';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

type StageSpawn = (
  command: string,
  options: { cwd: string; signal?: AbortSignal },
) => Promise<number>;

export interface ScriptsCoverageOptions {
  root?: string;
  spawn?: StageSpawn;
  log?: (message: string) => void;
  signal?: AbortSignal;
}

/** Run one pipeline command through the shell with the repo's local binaries on PATH. */
function shellSpawn(
  command: string,
  options: { cwd: string; signal?: AbortSignal },
): Promise<number> {
  const env = { ...process.env };
  env.PATH = `${join(options.cwd, 'node_modules', '.bin')}${delimiter}${env.PATH ?? ''}`;
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd: options.cwd,
      shell: true,
      stdio: 'inherit',
      env,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    child.once('error', reject);
    child.once('close', (code) => resolve(code ?? 1));
  });
}

async function acquirePipelineLock(coverageDirectory: string): Promise<() => Promise<void>> {
  const lockfilePath = join(coverageDirectory, PIPELINE_LOCK_NAME);
  try {
    return await lockfile.lock(coverageDirectory, {
      lockfilePath,
      realpath: false,
      stale: 30_000,
      update: 5_000,
      retries: 0,
    });
  } catch (error) {
    throw new Error(`another scripts coverage run holds ${lockfilePath}; wait for it to finish`, {
      cause: error,
    });
  }
}

function sweepStaleTempDirectories(coverageDirectory: string): void {
  for (const name of staleTempDirectories(readdirSync(coverageDirectory))) {
    const target = join(coverageDirectory, name);
    const stat = lstatSync(target);
    // Only real directories owned by this pipeline are swept; symlinks are never followed.
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      rmSync(target, { recursive: true, force: true });
    }
  }
}

async function runStages(
  stages: StagePlan[],
  runDirectory: string,
  root: string,
  spawnFn: StageSpawn,
  log: (message: string) => void,
  signal?: AbortSignal,
): Promise<number> {
  for (const stage of stages) {
    for (const command of stage.commands) {
      if (signal?.aborted) return 130;
      const isolated = withRunIsolation(command, runDirectory);
      log(`[scripts-coverage] ${stage.name}: ${isolated}`);
      const code = await spawnFn(isolated, { cwd: root, ...(signal ? { signal } : {}) });
      if (signal?.aborted) return 130;
      if (code !== 0) return code;
    }
  }
  return 0;
}

interface SignalTarget {
  once(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
  removeListener(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
}

/** Abort the pipeline on interrupt signals; the returned disposer removes the handlers. */
export function wireAbortSignals(
  controller: AbortController,
  target: SignalTarget = process,
): () => void {
  const abort = () => controller.abort();
  target.once('SIGINT', abort);
  target.once('SIGTERM', abort);
  return () => {
    target.removeListener('SIGINT', abort);
    target.removeListener('SIGTERM', abort);
  };
}

/** Entry point: run the pipeline with interrupt handling wired to an abort signal. */
export async function run(options: ScriptsCoverageOptions = {}): Promise<number> {
  const controller = new AbortController();
  const dispose = wireAbortSignals(controller);
  try {
    return await main({ ...options, signal: options.signal ?? controller.signal });
  } finally {
    dispose();
  }
}

/**
 * Run the full scripts coverage pipeline inside one fresh bounded temp directory. Every
 * stage keeps its raw V8 output for the final combined threshold check; the merge only ever
 * reads the current run directory and the directory is removed on success and failure alike.
 */
export async function main(options: ScriptsCoverageOptions = {}): Promise<number> {
  const root = options.root ?? repoRoot;
  const spawnFn = options.spawn ?? shellSpawn;
  const log = options.log ?? ((message: string) => console.log(message));
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    scripts?: Record<string, unknown>;
  };
  const stages = planStages(manifest.scripts ?? {});
  const coverageDirectory = join(root, 'coverage');
  mkdirSync(coverageDirectory, { recursive: true });
  const release = await acquirePipelineLock(coverageDirectory);
  let runDirectory: string | undefined;
  let exitCode = 0;
  try {
    sweepStaleTempDirectories(coverageDirectory);
    runDirectory = mkdtempSync(join(coverageDirectory, RUN_TEMP_PREFIX));
    exitCode = await runStages(stages, runDirectory, root, spawnFn, log, options.signal);
  } catch (error) {
    log(`[scripts-coverage] failed: ${error instanceof Error ? error.message : String(error)}`);
    exitCode = 1;
  } finally {
    try {
      if (runDirectory) rmSync(runDirectory, { recursive: true, force: true });
    } catch (error) {
      // Residue is bounded: the next run sweeps orphaned run directories at startup.
      log(
        `[scripts-coverage] temp cleanup incomplete: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      await release();
    } catch (error) {
      log(
        `[scripts-coverage] lock release incomplete: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return exitCode;
}
