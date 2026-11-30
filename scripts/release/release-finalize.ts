import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  evaluationFingerprint,
  repositoryRoot,
  requiredEvaluationAdapters,
} from '@kyrbis/evaluation/records/eval-fingerprint';
import { evaluationCaseFingerprints } from '@kyrbis/evaluation/suites/eval-suite-registry';
import { loadValueContract } from '@kyrbis/evaluation/value/value-contract';
import { sanitizeGitEnvironment } from '@kyrbis/shared/git/environment';
import { execaSync } from 'execa';
import writeFileAtomic from 'write-file-atomic';
import {
  createReleaseAttestation,
  type ReleaseAttestation,
  type ReleaseSubject,
  verifyReleaseAttestation,
} from './release-attestation.js';
import type { ReleaseValueBinding } from './release-state.js';
import { checkedPreparedState, readReleaseState } from './release-state.js';

interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type FinalizeRunner = (
  executable: string,
  args: string[],
  options: { cwd: string },
) => CommandResult;

const defaultRunner: FinalizeRunner = (executable, args, options) => {
  const result = execaSync(executable, args, {
    cwd: options.cwd,
    env: sanitizeGitEnvironment(),
    reject: false,
  });
  return {
    status: result.exitCode ?? null,
    stdout: result.stdout,
    stderr: result.stderr,
  };
};

const releaseFiles = ['package.json', 'pnpm-lock.yaml', 'release-attestation.json'] as const;

function checked(label: string, args: string[], root: string, runner: FinalizeRunner): string {
  const result = runner('git', args, { cwd: root });
  if (result.status !== 0) {
    throw new Error(`${label} failed: ${result.stderr || `exit ${String(result.status)}`}`);
  }
  return result.stdout;
}

function packageManifest(root: string): { name: string; version: string } {
  return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    name: string;
    version: string;
  };
}

function attestationSubject(
  artifact: string,
  tag: string,
  root: string,
  binding: { preparedHead: string; value: ReleaseValueBinding },
): ReleaseSubject {
  const manifest = packageManifest(root);
  const fingerprint = evaluationFingerprint(artifact);
  return {
    packageName: manifest.name,
    packageVersion: fingerprint.packageVersion,
    tag,
    artifactSha256: fingerprint.packageArtifactSha256,
    behaviorSha256: fingerprint.behaviorSha256,
    harnessVersion: fingerprint.harnessVersion,
    rulesSha256: fingerprint.rulesSha256,
    scenarios: fingerprint.scenarios,
    // Case fingerprints are the current evaluator contract (real repository), not
    // the candidate fixture root; behavior scenarios are likewise verified against
    // the release worktree by evaluationFingerprint.
    cases: evaluationCaseFingerprints(),
    requiredHosts: [...requiredEvaluationAdapters],
    preparedHead: binding.preparedHead,
    value: binding.value,
  };
}

export function finalizeReleaseVersion(
  runner: FinalizeRunner = defaultRunner,
  root = repositoryRoot,
): { pushCommand: string; tag: string } {
  const directory = join(root, '.release');
  const state = readReleaseState(directory);
  if (!state) throw new Error('Run pnpm run release:prepare with fresh Host Eval evidence first');
  const prepared = checkedPreparedState(directory, state);
  const manifest = packageManifest(root);
  if (manifest.version !== prepared.packageVersion) {
    throw new Error('Prepared candidate version does not match package.json');
  }
  const tag = `v${manifest.version}`;
  const branch = checked('Git branch', ['branch', '--show-current'], root, runner).trim();
  if (branch !== 'main') {
    throw new Error(`Release finalization requires main, found ${branch || 'detached'}`);
  }
  const head = checked('Git HEAD', ['rev-parse', '--verify', 'HEAD'], root, runner).trim();
  if (head !== prepared.preparedHead) {
    throw new Error(`Current HEAD ${head || 'unknown'} does not match preparedHead`);
  }
  const existing = runner('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], {
    cwd: root,
  });
  if (existing.status === 0) throw new Error(`Release tag already exists: ${tag}`);
  if (existing.status !== 1) {
    throw new Error(
      `Git tag check failed: ${existing.stderr || `exit ${String(existing.status)}`}`,
    );
  }
  const allowed = new Set<string>(releaseFiles);
  const status = checked('Git status', ['status', '--porcelain'], root, runner);
  for (const line of status.split('\n').filter(Boolean)) {
    const path = line.slice(3);
    if (!allowed.has(path)) throw new Error(`Unexpected release worktree change: ${path}`);
  }
  const attestation = createReleaseAttestation(manifest.name, prepared);
  verifyReleaseAttestation(
    attestation,
    attestationSubject(prepared.artifactPath, tag, root, {
      preparedHead: prepared.preparedHead,
      value: prepared.value,
    }),
  );
  writeFileAtomic.sync(
    join(root, 'release-attestation.json'),
    `${JSON.stringify(attestation, null, 2)}\n`,
  );
  checked('Git stage', ['add', '--', ...releaseFiles], root, runner);
  checked(
    'Release commit',
    ['commit', '-m', `chore(release): prepare ${manifest.version}`],
    root,
    runner,
  );
  checked('Signed release tag', ['tag', '-s', tag, '-m', `kyrbis ${tag}`], root, runner);
  return {
    pushCommand: `git push --atomic origin main refs/tags/${tag}`,
    tag,
  };
}

export function verifyCiRelease(artifact: string, tag: string, root = repositoryRoot): void {
  const path = join(root, 'release-attestation.json');
  const attestation = JSON.parse(readFileSync(path, 'utf8')) as ReleaseAttestation;
  // CI rebuilds the candidate and re-proves the attestation. The value contract digests are
  // re-derived from the checked-out repository; the report digest and preparedHead are bound by
  // the signed tag (redacted transcripts live outside Git) and must be present and well-formed.
  const contract = loadValueContract(root);
  const subject = attestationSubject(resolve(artifact), tag, root, {
    preparedHead: attestation.preparedHead,
    value: {
      corpusDigest: contract.corpusDigest,
      evaluatorContractSha256: contract.evaluatorContractSha256,
      valueReportSha256: attestation.value?.valueReportSha256 ?? '',
    },
  });
  verifyReleaseAttestation(attestation, subject);
}

export { verifyReleaseAttestation };
