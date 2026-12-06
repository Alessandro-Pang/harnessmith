import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertCandidateDependencies,
  isEvaluatorOnlyCandidatePath,
} from '../../support/candidate-package.ts';
import { safeReadFile } from './runtime-files.mjs';

/** @param {{ repo: string, repository: string, candidate: string, packageRoot: string }} context */
export function createProcessRuntime({ repo, repository, candidate, packageRoot }) {
  /**
   * @param {string} command
   * @param {string[]} args
   * @param {import('../support/types.mjs').RunOptions} [options]
   */
  function run(command, args, options = {}) {
    const result = spawnSync(command, args, {
      cwd: options.cwd ?? repo,
      encoding: 'utf8',
      env: { ...process.env, ...options.env },
      maxBuffer: 24 * 1024 * 1024,
      timeout: options.timeout ?? 240_000,
      killSignal: 'SIGKILL',
    });
    return {
      status: result.status,
      signal: result.signal,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      error: result.error?.message,
    };
  }

  /**
   * @param {string} command
   * @param {string[]} args
   * @param {import('../support/types.mjs').RunOptions} [options]
   */
  function checked(command, args, options = {}) {
    const result = run(command, args, options);
    if (result.status !== 0) {
      throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr || result.error}`);
    }
    return result;
  }

  /** @param {string} path */
  function fileDigest(path) {
    const state = safeReadFile(path, 8 * 1024 * 1024);
    return state.ok ? state.sha256 : null;
  }

  function assertCleanroomMatchesCandidate() {
    const entries = checked('tar', ['-tzf', candidate], { cwd: repository })
      .stdout.split(/\r?\n/)
      .filter(Boolean);
    // Extract the candidate exactly once and compare every entry by digest. Spawning one
    // `tar -xOf` per entry re-scans the whole archive each time (O(n^2) processes), which made
    // fixture preparation load-sensitive and blew the per-scenario process budget under preflight.
    const verifyRoot = mkdtempSync(join(tmpdir(), 'kyrbis-cleanroom-'));
    try {
      checked('tar', ['-xzf', candidate, '-C', verifyRoot], { cwd: repository });
      for (const entry of entries) {
        if (!entry.startsWith('package/') || entry.endsWith('/')) {
          throw new Error(`unexpected candidate tar entry: ${entry}`);
        }
        const packagePath = entry.slice('package/'.length);
        if (!packagePath || packagePath.split('/').includes('..')) {
          throw new Error(`unsafe candidate tar entry: ${entry}`);
        }
        const installedPath = join(packageRoot, packagePath);
        if (isEvaluatorOnlyCandidatePath(packagePath)) {
          if (existsSync(installedPath)) {
            throw new Error(`clean-room package exposes evaluator-only entry: ${packagePath}`);
          }
          continue;
        }
        if (!existsSync(installedPath)) {
          throw new Error(`clean-room package is missing candidate entry: ${packagePath}`);
        }
        const extracted = safeReadFile(join(verifyRoot, entry), 24 * 1024 * 1024);
        if (!extracted.ok) {
          throw new Error(`cannot read candidate tar entry: ${entry}`);
        }
        if (extracted.sha256 !== fileDigest(installedPath)) {
          throw new Error(`clean-room package differs from candidate entry: ${packagePath}`);
        }
      }
      assertCandidateDependencies(packageRoot);
    } finally {
      rmSync(verifyRoot, { recursive: true, force: true });
    }
  }

  /** @param {string} path @param {string | Buffer} content */
  function write(path, content) {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content);
  }

  return { run, checked, assertCleanroomMatchesCandidate, write };
}
