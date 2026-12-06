/** Isolated arm execution for the capture-effectiveness eval (T02-13).
 * One arm = one disposable HOME/repo plus a real CLI executor. Every command
 * is recorded with argv, exit code and output digests; secret material is
 * redacted from stored output. Probe execution lives in memory-capture-discovery.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostSearchPath } from '../../support/host-search-path.js';
import type { CliExecutor } from './memory-capture-executor.js';
import type { CaptureArm } from './memory-capture-metrics.js';
import { redactSyntheticSecret } from './memory-capture-probes.js';

export interface CapturedCommand {
  arm: CaptureArm;
  argv: string[];
  exitCode: number;
  stdoutDigest: string;
  stderrDigest: string;
  stdout: string;
  stdoutTruncated: boolean;
}

export interface ArmContext {
  arm: CaptureArm;
  executor: CliExecutor;
  env: NodeJS.ProcessEnv;
  repo: string;
  root: string;
  commands: CapturedCommand[];
}

export interface PipelineResult {
  exitCode: number;
  candidates: Array<{
    kind: string;
    key?: string;
    outcome: 'written' | 'proposed' | 'skipped' | 'failed' | 'unchanged';
    reasonCode: string;
    memoryId?: string;
  }>;
}

const stdoutLimit = 4096;

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function parseJson(stdout: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(stdout);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function createArmContext(
  arm: CaptureArm,
  executor: CliExecutor,
  workRoot: string,
): ArmContext {
  const root = mkdtempSync(join(workRoot, `capture-${arm}-`));
  const repo = join(root, 'repo');
  const home = join(root, 'home');
  const tmp = join(root, 'tmp');
  for (const path of [repo, home, tmp]) mkdirSync(path, { recursive: true });
  return {
    arm,
    executor,
    root,
    repo,
    commands: [],
    env: {
      HOME: home,
      HARNESS_HOME: join(home, '.kyrbis'),
      TMPDIR: tmp,
      TZ: 'UTC',
      PATH: hostSearchPath([process.env.PATH]),
    },
  };
}

export function exec(
  context: ArmContext,
  argv: string[],
): { command: CapturedCommand; json: Record<string, unknown> | null } {
  const result = context.executor.run(argv, context.env);
  const redacted = redactSyntheticSecret(result.stdout);
  const command: CapturedCommand = {
    arm: context.arm,
    argv,
    exitCode: result.exitCode,
    stdoutDigest: sha256(result.stdout),
    stderrDigest: sha256(result.stderr),
    stdout: redacted.slice(0, stdoutLimit),
    stdoutTruncated: redacted.length > stdoutLimit,
  };
  context.commands.push(command);
  return { command, json: parseJson(result.stdout) };
}

export function payloadFile(context: ArmContext, name: string, value: unknown): string {
  const path = join(context.root, `${name}.json`);
  writeFileSync(path, `${JSON.stringify(value)}\n`);
  return path;
}
