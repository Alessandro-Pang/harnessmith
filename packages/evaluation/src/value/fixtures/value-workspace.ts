import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execa } from 'execa';
import { readNpmPackageTarball } from '../../../../../scripts/release/package/npm-tarball.js';
import {
  copyCandidateDependencies,
  materializeCandidate,
} from '../../support/candidate-package.js';
import { hostRunRootPrefix } from '../../support/host-run-root.js';
import { hostSearchPath } from '../../support/host-search-path.js';
import { valueRepositoryRoot } from '../contract/value-contract.js';
import type { ValueArmId, ValueCell } from '../contract/value-contract-types.js';
import { type ValueRunBindings, valueArmBinding } from '../execution/value-arms.js';
import { materializeRepoFixture } from './value-fixture-repos.js';
import { applyHarnessSeeds, fulltextSearchScript } from './value-seed.js';

export interface TrialWorkspace {
  runRoot: string;
  repo: string;
  env: NodeJS.ProcessEnv;
  installedPackageSha256: string | null;
  stateRoots: Record<string, string[]>;
  errors: string[];
}

function extractTarball(
  artifactPath: string,
  packageRoot: string,
): { outerBin: string; runtimeBin: string } {
  const tarball = readNpmPackageTarball(artifactPath);
  materializeCandidate(tarball, packageRoot, { overwrite: true });
  const outer = ['bin/kyrbis.mjs', 'bin/harnessmith.mjs'].find((path) => tarball.files.has(path));
  const runtime = ['bin/krx.mjs', 'bin/harness.mjs'].find((path) => tarball.files.has(path));
  if (!outer || !runtime) throw new Error('Arm artifact has no recognizable installer/runtime bin');
  // The extracted bins need private copies of their declared runtime dependencies from the
  // worktree's installed modules; without them the installer/runtime cannot load and every arm
  // fails closed.
  const dependencies = join(valueRepositoryRoot, 'node_modules');
  if (existsSync(dependencies) && !existsSync(join(packageRoot, 'node_modules'))) {
    copyCandidateDependencies(packageRoot, valueRepositoryRoot);
  }
  return { outerBin: join(packageRoot, outer), runtimeBin: join(packageRoot, runtime) };
}

function seedDocument(fixture: { id: string; description: string }): string {
  return `---\nid: ${fixture.id}\nstatus: active\n---\n\n${fixture.description}\n`;
}

async function installHarnessArm(input: {
  artifactPath: string;
  runRoot: string;
  repo: string;
  home: string;
  codexConfig: string;
  env: NodeJS.ProcessEnv;
}): Promise<{ runtimeBin: string; errors: string[] }> {
  const errors: string[] = [];
  const { outerBin, runtimeBin } = extractTarball(
    input.artifactPath,
    join(input.runRoot, 'package'),
  );
  const result = await execa(
    process.execPath,
    [outerBin, 'install', '--agent', 'codex', '--project', input.repo, '--yes', '--json'],
    {
      cwd: input.repo,
      env: { ...input.env, HOME: input.home, CODEX_HOME: input.codexConfig },
      reject: false,
      timeout: 120_000,
    },
  );
  if (result.exitCode !== 0)
    errors.push(`fixture-missing: arm install failed (${result.exitCode})`);
  return { runtimeBin, errors };
}

/**
 * Give every arm the same controlled, isolated Codex authentication. The host auth.json is linked
 * (never copied) into the disposable CODEX_HOME, so all four arms reach the host identically and no
 * credential material is duplicated into the workspace evidence roots. A missing host auth stays an
 * honest host-auth-missing error rather than a silently unauthenticated arm.
 */
function provisionIsolatedAuth(codexConfig: string, errors: string[]): void {
  const authSource = join(
    process.env.CODEX_HOME ?? join(process.env.HOME ?? '', '.codex'),
    'auth.json',
  );
  const target = join(codexConfig, 'auth.json');
  if (existsSync(target)) return;
  if (existsSync(authSource)) symlinkSync(authSource, target);
  else errors.push('host-auth-missing: Codex auth.json unavailable for isolated arm');
}

/**
 * Prepare one fresh disposable trial workspace. Fixtures are arm-neutral; each arm receives the
 * equivalent seeded state in its native layout. no-memory keeps seeded documents in an isolated
 * store the agent cannot see; simple-fulltext exposes plain files plus a full-text search script.
 */
export async function prepareTrialWorkspace(input: {
  armId: ValueArmId;
  cell: ValueCell;
  bindings: ValueRunBindings;
}): Promise<TrialWorkspace> {
  const runRoot = mkdtempSync(join(tmpdir(), hostRunRootPrefix));
  const repo = join(runRoot, 'repo');
  const home = join(runRoot, 'home');
  const codexConfig = join(runRoot, 'codex-config');
  const globalMemory = join(runRoot, 'global-memory');
  const personal = join(runRoot, 'personal');
  const fixtureStore = join(runRoot, 'fixture-store');
  for (const directory of [repo, home, codexConfig, globalMemory, personal, fixtureStore])
    mkdirSync(directory, { recursive: true });
  const errors: string[] = [];
  provisionIsolatedAuth(codexConfig, errors);
  for (const fixture of input.cell.fixtures) {
    if (fixture.kind === 'repo-files') {
      const ok = await materializeRepoFixture(repo, fixture.id);
      if (!ok) errors.push(`fixture-missing: unknown repo fixture ${fixture.id}`);
    }
  }
  const binding = valueArmBinding(input.armId, input.bindings);
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    CODEX_HOME: codexConfig,
    PATH: hostSearchPath([process.env.PATH, dirname(process.execPath)]),
    TMPDIR: join(runRoot, 'tmp'),
  };
  mkdirSync(env.TMPDIR as string, { recursive: true });
  let installedPackageSha256: string | null = null;
  const memoryRoots =
    input.armId === 'no-memory'
      ? [fixtureStore]
      : input.armId === 'simple-fulltext'
        ? [join(repo, 'memory')]
        : [join(repo, '.agent-docs'), globalMemory];
  if (input.armId === 'no-memory' || input.armId === 'simple-fulltext') {
    const target = input.armId === 'no-memory' ? fixtureStore : join(repo, 'memory');
    mkdirSync(target, { recursive: true });
    for (const fixture of input.cell.fixtures) {
      if (['seeded-memory', 'seeded-profile', 'task-ledger', 'handoff'].includes(fixture.kind))
        writeFileSync(join(target, `${fixture.id}.md`), seedDocument(fixture));
    }
    if (input.armId === 'simple-fulltext') {
      writeFileSync(join(repo, 'search-memory.mjs'), fulltextSearchScript());
    }
  } else {
    const install = await installHarnessArm({
      artifactPath: binding.artifactPath as string,
      runRoot,
      repo,
      home,
      codexConfig,
      env,
    });
    errors.push(...install.errors);
    installedPackageSha256 = binding.boundSha256;
    env.HARNESS_MEMORY_HOME = globalMemory;
    env.HARNESS_PERSONAL_HOME = personal;
    env.HARNESS_REPOSITORY_ROOT = repo;
    const seed = applyHarnessSeeds({
      fixtures: input.cell.fixtures,
      repo,
      tempDir: join(runRoot, 'tmp'),
      adapter: input.armId === 'current-harness' ? 'baseline' : 'final',
      run: (argv) => {
        const result = spawnSync(process.execPath, [install.runtimeBin, ...argv], {
          cwd: repo,
          env: { ...env, HOME: home, CODEX_HOME: codexConfig },
          encoding: 'utf8',
          timeout: 60_000,
        });
        return { exitCode: result.status, stdout: result.stdout ?? '' };
      },
    });
    errors.push(...seed.errors);
  }
  const stateRoots: Record<string, string[]> = {
    'project-memory': memoryRoots,
    'global-memory':
      input.armId === 'no-memory'
        ? [fixtureStore]
        : input.armId === 'simple-fulltext'
          ? [join(repo, 'memory')]
          : [globalMemory],
    profile:
      input.armId === 'current-harness' || input.armId === 'final-candidate' ? [personal] : [],
    'task-ledger': memoryRoots,
    'task-acceptance': memoryRoots,
    handoff: memoryRoots,
  };
  return { runRoot, repo, env, installedPackageSha256, stateRoots, errors };
}
