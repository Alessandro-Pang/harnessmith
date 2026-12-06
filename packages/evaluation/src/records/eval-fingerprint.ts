import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { evalAdapterEnum } from '@kyrbis/cli/internal/adapter-registry';
import type { AgentName } from '@kyrbis/cli/internal/types';
import {
  type NpmPackageTarball,
  readNpmPackageTarball,
  releaseArtifactPath as resolveReleaseArtifactPath,
} from '../../../../scripts/release/package/npm-tarball.js';
import {
  type ScenarioCatalog,
  scenarioDependencyFingerprints,
  worktreeScenarioCatalog,
} from '../planning/eval-scenarios.js';
import { isEvaluatorOnlyCandidatePath } from '../support/candidate-package.js';
import { repositoryRoot } from '../support/repository-root.js';
import {
  assertCandidatePackageFiles,
  candidateRuleFingerprint,
  type RuleFingerprint,
} from './eval-rule-fingerprint.js';

export { repositoryRoot };
export const supportedAdapters = evalAdapterEnum();
export const requiredEvaluationAdapters = ['codex'] as const satisfies readonly AgentName[];

const requiredDistributionFiles = [
  'package.json',
  'bin/kyrbis.mjs',
  'bin/krx.mjs',
  'dist/cli.js',
  'template/entry/AGENTS.md',
  'dist/krx.mjs',
  'template/skills/krx-harness/manifest.json',
  'template/skills/krx-harness/assets/schemas/task.schema.json',
];
const hostCapabilityMatrixPath = 'packages/evaluation/catalog/hosts/host-capability-matrix.v1.json';

function parseJson<T>(content: Buffer, name: string): T {
  try {
    return JSON.parse(content.toString('utf8')) as T;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in candidate npm package ${name}: ${message}`);
  }
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function releaseArtifactPath(configured?: string): string {
  return resolveReleaseArtifactPath(configured, repositoryRoot);
}

function scenarioFingerprints(catalog: ScenarioCatalog): Record<string, string> {
  return Object.fromEntries(
    catalog.scenarios.map(({ id, prompt, setup, pass, forbidden }) => [
      id,
      sha256(JSON.stringify({ id, prompt, setup, pass, forbidden })),
    ]),
  );
}

export function evaluationScenarioFingerprints(): Record<string, string> {
  return scenarioFingerprints(worktreeScenarioCatalog(repositoryRoot));
}

function requiredFile(tarball: NpmPackageTarball, path: string): Buffer {
  const content = tarball.files.get(path);
  if (!content) throw new Error(`Candidate npm package is missing ${path}`);
  return content;
}

function assertCurrentReleaseContract(tarball: NpmPackageTarball): RuleFingerprint {
  const evaluatorOnly = [...tarball.files.keys()].filter(isEvaluatorOnlyCandidatePath);
  if (evaluatorOnly.length > 0) {
    throw new Error(
      `Candidate npm package must not ship evaluator-only data: ${evaluatorOnly.join(', ')}`,
    );
  }
  for (const path of requiredDistributionFiles) requiredFile(tarball, path);
  const candidatePackage = parseJson<{ name?: string; version?: string }>(
    requiredFile(tarball, 'package.json'),
    'package.json',
  );
  const currentPackage = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')) as {
    name: string;
    version: string;
  };
  if (
    candidatePackage.name !== currentPackage.name ||
    candidatePackage.version !== currentPackage.version
  ) {
    throw new Error('Candidate npm package name/version does not match the release worktree');
  }
  if (!isDeepStrictEqual(candidatePackage, currentPackage)) {
    throw new Error('Candidate package manifest does not match the release worktree');
  }
  const candidateHarness = parseJson<{ harnessVersion?: string }>(
    requiredFile(tarball, 'template/skills/krx-harness/manifest.json'),
    'template/skills/krx-harness/manifest.json',
  );
  const currentHarness = JSON.parse(
    readFileSync(
      join(repositoryRoot, 'template', 'skills', 'krx-harness', 'manifest.json'),
      'utf8',
    ),
  ) as { harnessVersion: string };
  if (candidateHarness.harnessVersion !== currentHarness.harnessVersion) {
    throw new Error('Candidate Harness version does not match the release worktree');
  }
  const rules = candidateRuleFingerprint(repositoryRoot, tarball);
  assertCandidatePackageFiles(repositoryRoot, tarball);
  return rules;
}

export function evaluationFingerprint(packageArtifactPath = releaseArtifactPath()) {
  const tarball = readNpmPackageTarball(packageArtifactPath);
  const rules = assertCurrentReleaseContract(tarball);
  const packageManifest = parseJson<{ version: string }>(
    requiredFile(tarball, 'package.json'),
    'package.json',
  );
  const harnessManifest = parseJson<{ harnessVersion: string }>(
    requiredFile(tarball, 'template/skills/krx-harness/manifest.json'),
    'template/skills/krx-harness/manifest.json',
  );
  const catalog = worktreeScenarioCatalog(repositoryRoot);
  return {
    packageVersion: packageManifest.version,
    harnessVersion: harnessManifest.harnessVersion,
    packageArtifactSha256: tarball.sha256,
    behaviorSha256: sha256(JSON.stringify({ schemaVersion: 1, rulesSha256: rules.rulesSha256 })),
    hostCapabilityMatrixSha256: sha256(
      readFileSync(join(repositoryRoot, hostCapabilityMatrixPath)),
    ),
    ...rules,
    scenarios: scenarioFingerprints(catalog),
    scenarioDependencies: scenarioDependencyFingerprints(catalog, repositoryRoot),
  };
}
