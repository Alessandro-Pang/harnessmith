/**
 * Host-neutral Memory scenario fixture preparation and initialization. The exact
 * candidate tarball is the only Harness source; the shared catalog supplies the
 * scenario and prompt variants unchanged. Host-specific auth/env/install steps
 * are injected through the `host` binding (never imported from an adapter here).
 *
 * @typedef {import('../catalog/memory-catalog.ts').MemoryScenario} MemoryScenario
 * @typedef {import('../memory-process.ts').MemoryProcessResult} MemoryProcessResult
 * @typedef {import('../memory-process.ts').MemoryProcessRunOptions} MemoryProcessRunOptions
 * @typedef {import('../reporting/memory-record.ts').MemoryRecordHost} MemoryRecordHost
 * @typedef {{
 *   id: string,
 *   createEnvironment: import('../memory-process.ts').MemoryEnvironmentBuilder,
 *   createProcessRuntime: (repo: string) => {
 *     run: (command: string, args: string[], options?: MemoryProcessRunOptions) => MemoryProcessResult,
 *     checked: (command: string, args: string[], options?: MemoryProcessRunOptions) => MemoryProcessResult,
 *   },
 *   prepareFixtureEnv: (setup: { root: string, repo: string, model: string }) => NodeJS.ProcessEnv,
 *   installArgs: (repo: string) => string[],
 *   hostIdentity: (model: string) => MemoryRecordHost,
 *   runTurns: (input: {
 *     model: string, repo: string, memory: string, env: NodeJS.ProcessEnv,
 *     scenarioSignal: AbortSignal, prompts: string[], recordDir: string, maxOutputBytes: number,
 *     sessionPlan: import('../catalog/memory-core-scenarios.ts').MemoryTurnSessionPlan[],
 *   }) => Promise<unknown[]>,
 *   extractTyped: (outputs: unknown[]) => { action?: unknown, reasonCode?: unknown } | undefined,
 *   turnSignal: (output: unknown) => { kind: string, completed: boolean },
 *   commandEvidence: (output: unknown) => import('../evidence/host-evidence.mjs').HostCommandEvidence[],
 *   turnReply?: (output: unknown) => string | null,
 *   redactEvidence?: (text: string) => string,
 *   shimDir?: (setup: { root: string }) => string,
 *   runBehaviorJudge?: import('./memory-scenario-review.mjs').MemoryReviewHost['runBehaviorJudge'],
 * }} MemoryScenarioHost
 */

import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { readNpmPackageTarball } from '../../../../../scripts/release/package/npm-tarball.ts';
import { readMemoryScenario } from '../catalog/memory-catalog.ts';
import {
  findingExperienceFixtureScenarios,
  writeFindingExperienceFixtures,
  writeSharedFindingFixture,
} from '../catalog/memory-finding-fixture.ts';
import { applyMemoryFixtureSeeds } from '../catalog/memory-fixture-seed.ts';
import { writeRecallReviewFixture } from '../catalog/memory-recall-fixture.ts';
import { installHarnessInvocationLedger } from '../evidence/host-invocation-ledger.mjs';
import { createMemoryStateReader } from '../state/memory-state.ts';

/**
 * @param {{ repository: string, scenarioId: string, variant: number, candidate: string, outputRoot: string, model: string, expectedPackageSha256?: string }} input
 *   `expectedPackageSha256` lets an in-process adapter bind the authorized candidate
 *   digest explicitly; it falls back to `HARNESS_EXPECTED_PACKAGE_SHA256` for
 *   disposable evaluator processes. Either way the shared check stays the only gate.
 * @param {MemoryScenarioHost} host
 */
export function prepareMemoryScenario(input, host) {
  const { repository, scenarioId, variant, candidate, outputRoot, model } = input;
  const runId = `${host.id}-memory-${scenarioId}-${variant}-${randomUUID().slice(0, 8)}`;
  const root = join(tmpdir(), `kyrbis-memory-eval-${randomUUID()}`);
  const repo = join(root, 'repo');
  const home = join(root, 'home');
  const memory = join(root, 'global-memory', 'memory');
  const personal = join(root, 'personal-data', 'personal');
  const temp = join(repo, '.harness-eval-tmp');
  const packageRoot = join(root, 'candidate');
  const recordDir = join(outputRoot, runId);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  process.on('exit', () => {
    rmSync(root, { recursive: true, force: true });
  });
  for (const path of [repo, home, memory, personal, temp, packageRoot, recordDir]) {
    mkdirSync(path, { recursive: true });
  }
  const { run, checked } = host.createProcessRuntime(repo);
  const { snapshot, semanticState } = createMemoryStateReader({ repo, memory });
  /** @type {ReturnType<typeof readNpmPackageTarball>} */
  let tarball;
  try {
    tarball = readNpmPackageTarball(candidate);
    const expectedPackageSha256 =
      input.expectedPackageSha256 ?? process.env.HARNESS_EXPECTED_PACKAGE_SHA256;
    if (expectedPackageSha256 && expectedPackageSha256 !== tarball.sha256) {
      throw new Error('Memory candidate artifact digest differs from the authorized candidate');
    }
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  for (const [path, content] of tarball.files) {
    const target = join(packageRoot, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, { flag: 'wx' });
  }
  const scenario = readMemoryScenario(
    JSON.parse(
      readFileSync(
        join(packageRoot, 'packages/evaluation/catalog/memory/scenarios.v1.json'),
        'utf8',
      ),
    ),
    scenarioId,
  );
  if (variant >= scenario.promptVariants.length) {
    throw new Error(`unknown memory scenario or prompt variant: ${scenarioId}/${variant}`);
  }
  /** @type {'global' | 'project'} */
  const scope =
    scenario.scope === 'global-profile' || scenario.scope === 'cross-session'
      ? 'global'
      : 'project';
  const packageJson = JSON.parse(tarball.files.get('package.json')?.toString('utf8') ?? '{}');
  const packageArtifactSha256 = tarball.sha256;
  return {
    repository,
    scenarioId,
    variant,
    candidate,
    model,
    runId,
    root,
    repo,
    home,
    memory,
    personal,
    temp,
    packageRoot,
    recordDir,
    run,
    checked,
    snapshot,
    semanticState,
    scenario,
    scope,
    packageVersion: String(packageJson.version ?? 'unknown'),
    packageArtifactSha256,
  };
}

/**
 * @param {ReturnType<typeof prepareMemoryScenario>} setup
 * @param {MemoryScenarioHost} host
 */
export function initializeMemoryFixture(setup, host) {
  const { repository, packageRoot, repo, home, memory, personal, temp, checked } = setup;
  const dependencies = join(repository, 'node_modules');
  if (!existsSync(dependencies)) throw new Error('Repository dependencies are unavailable');
  symlinkSync(dependencies, join(packageRoot, 'node_modules'));
  const nodeBin = process.execPath;
  const outerBin = join(packageRoot, 'bin/kyrbis.mjs');
  const hostEnv = host.prepareFixtureEnv({ root: setup.root, repo, model: setup.model });
  writeFileSync(
    join(repo, 'package.json'),
    '{"name":"memory-eval","private":true,"type":"module"}\n',
  );
  writeFileSync(join(repo, 'README.md'), '# Disposable Memory Evaluation\n');
  const env = host.createEnvironment({
    HARNESS_MEMORY_HOME: memory,
    HARNESS_PERSONAL_HOME: personal,
    HARNESS_REPOSITORY_ROOT: repo,
    TMPDIR: temp,
    HOME: home,
    PATH: [process.env.PATH, dirname(nodeBin)].filter(Boolean).join(delimiter),
    ...hostEnv,
  });
  checked('git', ['init', '-b', 'main'], { cwd: repo, env });
  checked(nodeBin, [outerBin, ...host.installArgs(repo)], { env });
  const harnessBin = join(packageRoot, 'bin/krx.mjs');
  checked(nodeBin, [harnessBin, 'init', 'global'], { env });
  checked(nodeBin, [harnessBin, 'init', 'project', repo, '--projection'], { cwd: repo, env });
  applyMemoryFixtureSeeds({
    globalMemory: setup.scenario.setup.globalMemory,
    projectMemory: setup.scenario.setup.projectMemory,
    context: { repo, tempDir: temp, projectMemoryRoot: realpathSync(join(repo, '.agent-docs')) },
    run: (argv) => checked(nodeBin, [harnessBin, ...argv], { cwd: repo, env }),
  });
  // The cross-session review request must be routable: materialize the concrete fixture
  // diff the follow-up prompt assesses (never an ambiguous "review this change").
  if (setup.scenario.id === 'cross-session-recall') writeRecallReviewFixture(repo);
  // Finding/experience capture requests assess real verified content: materialize the
  // diagnosis report / reusable lesson the prompt persists (never a hollow shell).
  if (findingExperienceFixtureScenarios.includes(setup.scenario.id))
    writeFindingExperienceFixtures(repo);
  // The explicit shared write assesses a REAL cross-project report (conclusion,
  // evidence, sourceRefs, sourceProject): materialize it so the agent never invents.
  if (setup.scenario.id === 'shared-write-finding') writeSharedFindingFixture(repo);
  // Hosts with fixture-controlled bare `krx`/`kyrbis` PATH shims get the private
  // invocation ledger installed over those shims AFTER seeding (setup runs through
  // the candidate bin directly, so the journal starts empty for the guest). Hosts
  // without a shim directory keep the strict text evidence path unchanged.
  const shimDir = host.shimDir?.({ root: setup.root });
  const invocationLedger = shimDir
    ? installHarnessInvocationLedger({ root: setup.root, shimDir, packageRoot, nodeBin })
    : undefined;
  return { nodeBin, harnessBin, env, ...(invocationLedger ? { invocationLedger } : {}) };
}
