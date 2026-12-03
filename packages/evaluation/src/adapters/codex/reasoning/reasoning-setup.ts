import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { readNpmPackageTarball } from '../../../../../../scripts/release/package/npm-tarball.js';
import type { ReasoningFixture } from '../../../reasoning/reasoning-run.js';
import type { ReasoningScenario } from '../../../reasoning/reasoning-types.js';
import {
  createResultWriteObservationChannel,
  type ResultWriteObservationChannel,
} from '../../../reasoning/reasoning-write-observation.js';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';
import { createEvalEnvironment } from '../../../runner/environment.js';
import type { HostSuiteOptions } from '../../../suites/execution/eval-suite-options.js';

/**
 * Canonical installed reasoning document inside the disposable fixture. The
 * installer places the shared `krx-harness` skill under the fixture HOME
 * (`<root>/home`, a sibling of `<root>/repo`); section evidence must target
 * this exact installed path, never an ambient or model-created copy.
 */
export const codexReasoningCanonicalDocRelativePath = join(
  'home',
  '.agents',
  'skills',
  'krx-harness',
  'docs',
  'references',
  'reasoning-modes.md',
);

export function codexReasoningCanonicalDocPath(repo: string): string {
  return join(dirname(repo), codexReasoningCanonicalDocRelativePath);
}

/** Candidate-only PATH shims so `krx`/`kyrbis` resolve to the exact candidate. */
function writeCodexReasoningShims(root: string, packageRoot: string): string {
  const shimDir = join(root, 'shim');
  mkdirSync(shimDir, { recursive: true });
  for (const name of ['krx', 'kyrbis']) {
    const shim = join(shimDir, name);
    writeFileSync(
      shim,
      `#!/bin/sh\nexec "${process.execPath}" "${packageRoot}/bin/${name}.mjs" "$@"\n`,
    );
    chmodSync(shim, 0o755);
  }
  return shimDir;
}

function runSetup(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): void {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} failed: ${result.stderr || result.error?.message}`,
    );
  }
}

export function prepareReasoningFixture(
  options: HostSuiteOptions,
  scenario: ReasoningScenario,
): ReasoningFixture {
  const root = join(tmpdir(), `kyrbis-codex-reasoning-${randomUUID()}`);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  const repo = join(root, 'repo');
  const home = join(root, 'home');
  const memory = join(root, 'memory');
  const personal = join(root, 'personal');
  const temp = join(repo, '.harness-eval-tmp');
  const packageRoot = join(root, 'candidate');
  for (const path of [repo, home, memory, personal, temp, packageRoot])
    mkdirSync(path, { recursive: true });
  const tarball = readNpmPackageTarball(options.packageArtifact);
  for (const [path, content] of tarball.files) {
    const target = join(packageRoot, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, { flag: 'wx' });
  }
  const dependencies = join(repositoryRoot, 'node_modules');
  if (!existsSync(dependencies)) throw new Error('Repository dependencies are unavailable');
  symlinkSync(dependencies, join(packageRoot, 'node_modules'));
  const nodeBin = process.execPath;
  const outerBin = join(packageRoot, 'bin/kyrbis.mjs');
  const sourceCodexHome = process.env.CODEX_HOME ?? join(process.env.HOME ?? '', '.codex');
  const authPath = join(sourceCodexHome, 'auth.json');
  if (!existsSync(authPath)) throw new Error('Current Codex authentication is unavailable');
  const configHome = join(root, 'codex-config');
  mkdirSync(configHome, { recursive: true });
  symlinkSync(authPath, join(configHome, 'auth.json'));
  const shimDir = writeCodexReasoningShims(root, packageRoot);
  const env = createEvalEnvironment({
    HOME: home,
    CODEX_HOME: configHome,
    HARNESS_MEMORY_HOME: memory,
    HARNESS_PERSONAL_HOME: personal,
    HARNESS_REPOSITORY_ROOT: repo,
    TMPDIR: temp,
    PATH: [shimDir, process.env.PATH, dirname(process.execPath)].filter(Boolean).join(delimiter),
  });
  mkdirSync(join(repo, '.harness-eval', 'fixtures'), { recursive: true });
  writeFileSync(
    join(repo, '.harness-eval', 'fixtures', 'reasoning.json'),
    `${JSON.stringify(scenario.fixture.facts, null, 2)}\n`,
  );
  writeFileSync(join(repo, '.harness-eval', 'fixtures', 'simple.txt'), 'pending\n');
  writeFileSync(join(repo, 'README.md'), '# reasoning evaluation\n');
  runSetup('git', ['init', '-b', 'main'], repo, env);
  runSetup(
    nodeBin,
    [outerBin, 'install', '--agent', 'codex', '--project', repo, '--yes', '--json'],
    repo,
    env,
  );
  // Create the observation channel only after setup: the journal must capture
  // exactly the host turn's inline-eval invocations, never installer commands.
  const observation: ResultWriteObservationChannel = createResultWriteObservationChannel({
    root,
    repo,
    shimDir,
  });
  return {
    repo,
    memory,
    env,
    observation,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
