import { chmodSync, constants, copyFileSync, existsSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type EvaluationGateResult,
  gateEvaluationRecords,
} from '@kyrbis/evaluation/contracts/eval-contract';
import {
  evaluationFingerprint,
  releaseArtifactPath,
  requiredEvaluationAdapters,
} from '@kyrbis/evaluation/records/eval-fingerprint';
import type { ValueReport } from '@kyrbis/evaluation/value/value-report';
import { sanitizeGitEnvironment } from '@kyrbis/shared/git/environment';
import { execaSync } from 'execa';
import { readNpmPackageTarball } from './package/npm-tarball.js';
import { readPreparedHead } from './release-checkout.js';
import { publishArguments, releaseOptions } from './release-publish-options.js';
import {
  checkedResumeState,
  type ReleaseState,
  readReleaseState,
  releaseStateDirectory,
  writeReleaseState,
} from './release-state.js';
import { persistReleaseValueBinding, requireReleaseValueReport } from './release-value-evidence.js';

interface ReleaseResult {
  status: number | null;
  signal: string | null;
  stdout?: string;
  stderr?: string;
  error?: Error;
}

interface ReleaseOptions {
  env: NodeJS.ProcessEnv;
  stdio: 'inherit' | 'pipe';
}

export type ReleaseRunner = (
  executable: string,
  args: string[],
  options: ReleaseOptions,
) => ReleaseResult;

export type ReleaseEvaluator = (artifact: string) => EvaluationGateResult;

const defaultRunner: ReleaseRunner = (executable, args, options) => {
  const result = execaSync(executable, args, {
    env: sanitizeGitEnvironment(options.env),
    reject: false,
    stdio: options.stdio,
  });
  return {
    status: result.exitCode ?? null,
    signal: result.signal ?? null,
    ...(result.stdout === undefined ? {} : { stdout: result.stdout }),
    ...(result.stderr === undefined ? {} : { stderr: result.stderr }),
    ...(result.failed
      ? { error: new Error(result.shortMessage ?? result.message ?? 'subprocess failed') }
      : {}),
  };
};

function checkedRun(
  label: string,
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  runner: ReleaseRunner,
): void {
  const result = runner(executable, args, { env, stdio: 'inherit' });
  if (result.status !== 0) {
    const reason = result.error?.message || result.signal || `exit ${String(result.status)}`;
    throw new Error(`${label} failed: ${reason}`);
  }
}

function prepareRelease(
  source: string,
  directory: string,
  runner: ReleaseRunner,
  evaluator: ReleaseEvaluator,
  valueReportPath?: string,
): ReleaseState {
  const preparedHead = readPreparedHead(runner);
  const fingerprint = evaluationFingerprint(source);
  const artifactName = `${fingerprint.packageArtifactSha256.slice(0, 16)}-${basename(source)}`;
  const artifact = join(directory, artifactName);
  let created = false;
  if (existsSync(artifact)) {
    if (readNpmPackageTarball(artifact).sha256 !== fingerprint.packageArtifactSha256) {
      throw new Error(`Prepared release artifact path contains different bytes: ${artifact}`);
    }
  } else {
    copyFileSync(source, artifact, constants.COPYFILE_EXCL);
    created = true;
  }
  chmodSync(artifact, 0o400);
  const env = { ...process.env, HARNESS_RELEASE_ARTIFACT: artifact };
  const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  let evaluation: EvaluationGateResult | undefined;
  let valueReport: ValueReport | undefined;
  try {
    checkedRun('Release checks', pnpm, ['run', 'release:check'], env, runner);
    evaluation = evaluator(artifact);
    if (evaluation.inheritedBehaviorCoverageCount !== 0) {
      throw new Error(
        'Inherited Host evaluation coverage is historical read-only; current releases require exact artifact coverage',
      );
    }
    // This iteration disables the risk exception: a frozen measured four-arm report is mandatory.
    valueReport = requireReleaseValueReport(
      valueReportPath,
      fingerprint.packageArtifactSha256,
      preparedHead,
    );
    const after = readNpmPackageTarball(artifact).sha256;
    if (fingerprint.packageArtifactSha256 !== after) {
      throw new Error('Candidate package artifact changed during release checks');
    }
    if (
      evaluation &&
      (evaluation.packageArtifactSha256 !== fingerprint.packageArtifactSha256 ||
        evaluation.behaviorSha256 !== fingerprint.behaviorSha256)
    ) {
      throw new Error('Host evaluation result does not match the prepared release candidate');
    }
  } catch (error) {
    if (created) rmSync(artifact, { force: true });
    throw error;
  }
  const reportPath = resolve(valueReportPath ?? (process.env.HARNESS_VALUE_REPORT as string));
  const value = persistReleaseValueBinding(
    directory,
    reportPath,
    fingerprint.packageArtifactSha256,
    preparedHead,
    valueReport.contract,
  );
  const previous = readReleaseState(directory);
  const state: ReleaseState = {
    schemaVersion: 6,
    status: 'prepared',
    artifactPath: artifact,
    artifactSha256: fingerprint.packageArtifactSha256,
    packageVersion: fingerprint.packageVersion,
    preparedAt: new Date().toISOString(),
    preparedHead,
    value,
    evaluation: {
      assurance: 'maintainer-attested-structure',
      coverageCount: evaluation?.coverageCount ?? 0,
      exactArtifactCoverageCount: evaluation?.exactArtifactCoverageCount ?? 0,
      inheritedBehaviorCoverageCount: evaluation?.inheritedBehaviorCoverageCount ?? 0,
      inheritedFrom: evaluation?.inheritedFrom ?? [],
      evidence: evaluation?.evidence ?? { exact: [], inherited: [], infraBlocked: [] },
      packageArtifactSha256: fingerprint.packageArtifactSha256,
      behaviorSha256: fingerprint.behaviorSha256,
      harnessVersion: fingerprint.harnessVersion,
      rulesSha256: fingerprint.rulesSha256,
      scenarios: fingerprint.scenarios,
      cases: evaluation?.cases ?? {},
      requiredHosts: [...requiredEvaluationAdapters],
    },
  };
  writeReleaseState(directory, state);
  if (
    previous &&
    resolve(previous.artifactPath) !== artifact &&
    dirname(resolve(previous.artifactPath)) === directory
  ) {
    rmSync(resolve(previous.artifactPath), { force: true });
  }
  return state;
}

export function releasePublishGuard(env: NodeJS.ProcessEnv = process.env): void {
  if (env.HARNESS_RELEASE_WORKFLOW === '1') return;
  throw new Error(
    'Direct worktree npm publish is unsupported. Run pnpm run release:prepare once, then pnpm run release:publish; a failed publish can be resumed without rerunning release checks.',
  );
}

export function releaseCandidate(
  args: string[],
  runner: ReleaseRunner = defaultRunner,
  evaluator: ReleaseEvaluator = (artifact) => gateEvaluationRecords({ packageArtifact: artifact }),
): void {
  const options = releaseOptions(args);
  if (options.acceptEvalRisk) {
    throw new Error(
      'The Host-eval risk exception is disabled for this iteration; a release requires a frozen measured four-arm value report bound to the exact candidate/HEAD.',
    );
  }
  const directory = releaseStateDirectory(options.stateDir);
  const existing = readReleaseState(directory);
  const configuredArtifact = options.packageArtifact ?? process.env.HARNESS_RELEASE_ARTIFACT;
  const source =
    configuredArtifact === undefined
      ? existing
        ? undefined
        : releaseArtifactPath()
      : releaseArtifactPath(configuredArtifact);
  const state = source
    ? prepareRelease(source, directory, runner, evaluator, options.valueReport)
    : checkedResumeState(directory, existing as ReleaseState, readPreparedHead(runner));
  if (options.prepareOnly) return;

  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const env = {
    ...process.env,
    HARNESS_RELEASE_ARTIFACT: state.artifactPath,
    HARNESS_RELEASE_WORKFLOW: '1',
  };
  checkedRun(
    'npm publish',
    npm,
    ['publish', state.artifactPath, ...publishArguments(options)],
    env,
    runner,
  );
  if (!options.dryRun) {
    writeReleaseState(directory, {
      ...state,
      status: 'published',
      publishedAt: new Date().toISOString(),
    });
  }
}

const entry = process.argv[1] ? resolve(process.argv[1]) : '';
if (entry === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] === 'guard') releasePublishGuard();
    else releaseCandidate(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
