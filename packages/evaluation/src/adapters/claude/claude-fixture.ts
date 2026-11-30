import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readNpmPackageTarball } from '../../../../../scripts/release/package/npm-tarball.js';
import { type MemoryScenario, readMemoryScenario } from '../../memory/catalog/memory-catalog.js';
import { applyMemoryFixtureSeeds } from '../../memory/catalog/memory-fixture-seed.js';
import { createMemoryStateReader } from '../../memory/state/memory-state.js';
import type { HostEvalAttempt } from '../../planning/eval-runner.js';
import type { EvaluationCase } from '../../suites/registry/eval-suite-registry.js';
import type { HostAdapterContext } from '../host-adapter.js';
import { type ClaudeProcessResult, createClaudeProcessRuntime } from './claude-state.js';

export interface ClaudeFixture {
  runId: string;
  root: string;
  repo: string;
  home: string;
  memory: string;
  personal: string;
  temp: string;
  packageRoot: string;
  configDir: string;
  shimDir: string;
  recordDir: string;
  nodeBin: string;
  outerBin: string;
  harnessBin: string;
  scenario: MemoryScenario;
  variant: number;
  scope: 'global' | 'project';
  packageVersion: string;
  packageArtifactSha256: string;
  run: (
    command: string,
    args: string[],
    options?: { cwd?: string; env?: NodeJS.ProcessEnv },
  ) => ClaudeProcessResult;
  checked: (
    command: string,
    args: string[],
    options?: { cwd?: string; env?: NodeJS.ProcessEnv },
  ) => ClaudeProcessResult;
  snapshot: (scope: 'global' | 'project') => { files: Record<string, string> };
  semanticState: () => { global: Record<string, string>; project: Record<string, string> };
  env?: NodeJS.ProcessEnv;
  authMode?: 'api-key' | 'credentials-file' | 'ambient';
}

/**
 * Disposable per-attempt fixture. The exact candidate tarball is the only
 * Harness source; the shared catalog supplies the scenario and prompt variants
 * unchanged, and shared fixture seeds prepare durable state.
 */
export function prepareClaudeFixture(input: {
  entry: EvaluationCase;
  context: HostAdapterContext;
  attempt: HostEvalAttempt;
  outputDir: string;
}): ClaudeFixture {
  const { entry, context, outputDir } = input;
  const variant = entry.promptVariant ?? 0;
  const runId = `claude-memory-${entry.sourceId}-${variant}-${randomUUID().slice(0, 8)}`;
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-claude-eval-'));
  chmodSync(root, 0o700);
  const paths = {
    repo: join(root, 'repo'),
    home: join(root, 'home'),
    memory: join(root, 'global-memory', 'memory'),
    personal: join(root, 'personal-data', 'personal'),
    packageRoot: join(root, 'candidate'),
    configDir: join(root, 'claude-config'),
    shimDir: join(root, 'shim'),
  };
  const temp = join(paths.repo, '.harness-eval-tmp');
  for (const path of [...Object.values(paths), temp, outputDir]) {
    mkdirSync(path, { recursive: true });
  }
  let tarball: ReturnType<typeof readNpmPackageTarball>;
  try {
    tarball = readNpmPackageTarball(context.packageArtifact);
    if (context.expectedPackageSha256 !== tarball.sha256) {
      throw new Error('Claude candidate artifact digest differs from the authorized candidate');
    }
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  for (const [path, content] of tarball.files) {
    const target = join(paths.packageRoot, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, { flag: 'wx' });
  }
  const scenario = readMemoryScenario(
    JSON.parse(
      readFileSync(
        join(paths.packageRoot, 'packages/evaluation/catalog/memory/scenarios.v1.json'),
        'utf8',
      ),
    ),
    entry.sourceId,
  );
  if (variant >= scenario.promptVariants.length) {
    throw new Error(`unknown memory scenario or prompt variant: ${entry.sourceId}/${variant}`);
  }
  const packageJson = JSON.parse(tarball.files.get('package.json')?.toString('utf8') ?? '{}') as {
    version?: unknown;
  };
  const { run, checked } = createClaudeProcessRuntime(paths.repo);
  const { snapshot, semanticState } = createMemoryStateReader({
    repo: paths.repo,
    memory: paths.memory,
  });
  return {
    runId,
    root,
    ...paths,
    temp,
    recordDir: outputDir,
    nodeBin: process.execPath,
    outerBin: join(paths.packageRoot, 'bin', 'kyrbis.mjs'),
    harnessBin: join(paths.packageRoot, 'bin', 'krx.mjs'),
    scenario,
    variant,
    scope:
      scenario.scope === 'global-profile' || scenario.scope === 'cross-session'
        ? 'global'
        : 'project',
    packageVersion: String(packageJson.version ?? 'unknown'),
    packageArtifactSha256: tarball.sha256,
    run,
    checked,
    snapshot,
    semanticState,
  };
}

/** Seed durable state through the shared, host-neutral fixture pipeline. */
export function seedClaudeFixture(fixture: ClaudeFixture): void {
  const env = fixture.env;
  if (!env) throw new Error('Claude fixture environment is not initialized');
  applyMemoryFixtureSeeds({
    globalMemory: fixture.scenario.setup.globalMemory,
    projectMemory: fixture.scenario.setup.projectMemory,
    context: {
      repo: fixture.repo,
      tempDir: fixture.temp,
      projectMemoryRoot: realpathSync(join(fixture.repo, '.agent-docs')),
    },
    run: (argv) =>
      fixture.checked(fixture.nodeBin, [fixture.harnessBin, ...argv], {
        cwd: fixture.repo,
        env,
      }),
  });
}

export function disposeClaudeFixture(fixture: ClaudeFixture): void {
  rmSync(fixture.root, { recursive: true, force: true });
}
