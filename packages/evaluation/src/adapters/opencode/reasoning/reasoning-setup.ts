/**
 * OpenCode reasoning fixture preparation (adapter-side auth/env/install). The
 * shared reasoning flow owns the scenario, budgets, and result persistence; the
 * exact candidate tarball is the only Harness source. XDG isolation and explicit
 * provider-secret forwarding match the OpenCode memory/behavior bindings.
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readNpmPackageTarball } from '../../../../../../scripts/release/package/npm-tarball.js';
import type { ReasoningFixture } from '../../../reasoning/reasoning-run.js';
import type { ReasoningScenario } from '../../../reasoning/reasoning-types.js';
import {
  createResultWriteObservationChannel,
  type ResultWriteObservationChannel,
} from '../../../reasoning/reasoning-write-observation.js';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';
import type { HostSuiteOptions } from '../../../suites/execution/eval-suite-options.js';
import { createOpenCodeEnvironment, prepareOpenCodeFixtureEnv } from '../opencode-environment.js';

/**
 * Canonical installed reasoning document inside the disposable fixture. The
 * installer places the shared `krx-harness` skill under the fixture HOME
 * (`<root>/home`, a sibling of `<root>/repo`); section evidence must target
 * this exact installed path, never an ambient or model-created copy.
 */
export const openCodeReasoningCanonicalDocRelativePath = join(
  'home',
  '.agents',
  'skills',
  'krx-harness',
  'docs',
  'references',
  'reasoning-modes.md',
);

/**
 * The candidate-extracted copy of the same installed skill. The candidate `krx`
 * resolves bootstrap route.load to this evaluator-controlled location, so a real
 * host following route.load reads the document here. It is the genuine candidate
 * tarball content (never a model-created copy), so it is an accepted canonical
 * layout alongside the HOME install copy.
 */
export const openCodeReasoningCandidateDocRelativePath = join(
  'candidate',
  'template',
  'skills',
  'krx-harness',
  'docs',
  'references',
  'reasoning-modes.md',
);

export function openCodeReasoningCanonicalDocPath(repo: string): string {
  return join(dirname(repo), openCodeReasoningCanonicalDocRelativePath);
}

/** Every accepted canonical document layout for the fixture (HOME install + candidate). */
export function openCodeReasoningCanonicalDocPaths(repo: string): string[] {
  return [
    openCodeReasoningCanonicalDocPath(repo),
    join(dirname(repo), openCodeReasoningCandidateDocRelativePath),
  ];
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

export function prepareOpenCodeReasoningFixture(
  options: HostSuiteOptions,
  scenario: ReasoningScenario,
): ReasoningFixture {
  const root = join(tmpdir(), `kyrbis-opencode-reasoning-${randomUUID()}`);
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
  const fixtureEnv = prepareOpenCodeFixtureEnv({ root, repo, model: options.model });
  const env = createOpenCodeEnvironment({
    HOME: home,
    HARNESS_MEMORY_HOME: memory,
    HARNESS_PERSONAL_HOME: personal,
    HARNESS_REPOSITORY_ROOT: repo,
    ...fixtureEnv,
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
    [outerBin, 'install', '--agent', 'opencode', '--project', repo, '--yes', '--json'],
    repo,
    env,
  );
  // Create the observation channel only after setup: the journal must capture
  // exactly the host turn's inline-eval invocations, never installer commands.
  const observation: ResultWriteObservationChannel = createResultWriteObservationChannel({
    root,
    repo,
    shimDir: join(root, 'shim'),
  });
  return {
    repo,
    memory,
    env,
    observation,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
