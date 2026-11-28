import assert from 'node:assert/strict';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { elementAt } from '../../packages/harness/src/__tests__/helpers/harness.js';
import { candidateArtifact, currentFingerprint, temporaryDirectory } from './run-fixture.js';

const root = join(import.meta.dirname, '..', '..');
const modulePath = join(root, 'scripts', 'release', 'release-version.ts');

test('release version prepare leaves the GitHub Releases pointer unchanged and produces an exact candidate', async () => {
  assert.ok(existsSync(modulePath), 'release version workflow module is missing');
  const { prepareReleaseVersion } = await import('../../scripts/release/release-version.js');
  const fixture = temporaryDirectory();
  mkdirSync(join(fixture, '.release'));
  writeFileSync(join(fixture, 'package.json'), '{"name":"fixture","version":"1.2.3"}\n');
  writeFileSync(join(fixture, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  const changelog = '# Changelog\n\nSee https://github.com/example/project/releases.\n';
  writeFileSync(join(fixture, 'CHANGELOG.md'), changelog);
  const calls: string[][] = [];
  const runner = (_executable: string, args: string[]) => {
    calls.push(args);
    if (elementAt(args, 0) === 'status') return { status: 0, stdout: '', stderr: '' };
    if (elementAt(args, 0) === 'branch') return { status: 0, stdout: 'main\n', stderr: '' };
    if (elementAt(args, 0) === 'rev-parse')
      return { status: 0, stdout: `${'a'.repeat(40)}\n`, stderr: '' };
    if (elementAt(args, 0) === 'version') {
      writeFileSync(join(fixture, 'package.json'), '{"name":"fixture","version":"1.2.4"}\n');
      return { status: 0, stdout: 'v1.2.4\n', stderr: '' };
    }
    if (elementAt(args, 0) === 'pack') {
      const candidate = join(fixture, '.release', 'fixture-1.2.4.tgz');
      writeFileSync(candidate, 'candidate');
      return {
        status: 0,
        stdout: JSON.stringify([{ filename: 'fixture-1.2.4.tgz' }]),
        stderr: '',
      };
    }
    return { status: 0, stdout: '', stderr: '' };
  };

  const result = prepareReleaseVersion(['patch'], runner, {
    root: fixture,
  });

  assert.equal(result.version, '1.2.4');
  assert.equal(result.tag, 'v1.2.4');
  assert.equal(result.preparedHead, 'a'.repeat(40));
  assert.equal(result.candidate, join(fixture, '.release', 'fixture-1.2.4.tgz'));
  assert.equal(readFileSync(join(fixture, 'CHANGELOG.md'), 'utf8'), changelog);
  assert.ok(
    calls.some((args) => args.join(' ') === 'version patch --no-git-tag-version --ignore-scripts'),
  );
  assert.ok(!calls.some((args) => args.some((arg) => /sbom/i.test(arg))));
  assert.ok(calls.some((args) => args.join(' ') === 'run preflight'));
  assert.ok(
    calls.some((args) => elementAt(args, 0) === 'pack' && args.includes('--ignore-scripts')),
  );
});

test('release attestation rejects a candidate digest that differs from local gates', async () => {
  assert.ok(existsSync(modulePath), 'release version workflow module is missing');
  const { verifyReleaseAttestation } = await import('../../scripts/release/release-version.js');
  assert.throws(
    () =>
      verifyReleaseAttestation(
        {
          schemaVersion: 5,
          packageName: 'harnessmith',
          packageVersion: '0.5.0',
          tag: 'v0.5.0',
          artifactSha256: 'a'.repeat(64),
          behaviorSha256: 'd'.repeat(64),
          harnessVersion: '2.4.0',
          rulesSha256: 'b'.repeat(64),
          scenarios: {},
          requiredHosts: ['codex'],
          coverageCount: 0,
          exactArtifactCoverageCount: 0,
          inheritedBehaviorCoverageCount: 0,
          inheritedFrom: [],
          evidence: {
            exact: [],
            inherited: [],
            infraBlocked: [],
          },
          assurance: 'maintainer-attested-structure',
          preparedAt: '2026-08-24T12:00:00.000Z',
        },
        {
          packageName: 'harnessmith',
          packageVersion: '0.5.0',
          tag: 'v0.5.0',
          artifactSha256: 'c'.repeat(64),
          behaviorSha256: 'd'.repeat(64),
          harnessVersion: '2.4.0',
          rulesSha256: 'b'.repeat(64),
          scenarios: {},
          requiredHosts: ['codex'],
        },
      ),
    /artifact digest/i,
  );
});

test('release attestation preserves an explicit risk exception without claiming full coverage', async () => {
  const { verifyReleaseAttestation } = await import('../../scripts/release/release-version.js');
  const subject = {
    packageName: 'harnessmith',
    packageVersion: '0.6.0',
    tag: 'v0.6.0',
    artifactSha256: 'a'.repeat(64),
    behaviorSha256: 'b'.repeat(64),
    harnessVersion: '2.5.0',
    rulesSha256: 'c'.repeat(64),
    scenarios: { 'memory-autopilot-unprompted': 'd'.repeat(64) },
    requiredHosts: ['codex'],
  };
  const attestation = {
    schemaVersion: 5 as const,
    ...subject,
    coverageCount: 0,
    exactArtifactCoverageCount: 0,
    inheritedBehaviorCoverageCount: 0,
    inheritedFrom: [],
    evidence: {
      exact: [],
      inherited: [],
      infraBlocked: [],
    },
    assurance: 'maintainer-attested-risk-exception' as const,
    riskAcceptance: {
      schemaVersion: 1 as const,
      acceptedAt: '2026-08-26T09:00:00.000Z',
      authorizedBy: 'user' as const,
      reason: 'Explicitly accepted known Host Eval risk for 0.6.0.',
      uncoveredScenarios: ['codex/memory-autopilot-unprompted'],
      packageVersion: '0.6.0',
      packageArtifactSha256: 'a'.repeat(64),
    },
    preparedAt: '2026-08-26T09:00:00.000Z',
  };

  assert.doesNotThrow(() => verifyReleaseAttestation(attestation, subject));
  assert.throws(
    () =>
      verifyReleaseAttestation(
        {
          ...attestation,
          riskAcceptance: {
            ...attestation.riskAcceptance,
            packageArtifactSha256: 'e'.repeat(64),
          },
        },
        subject,
      ),
    /required Host evaluation matrix/i,
  );
});

test('tag publication workflow uses GitHub OIDC and the attested exact candidate', () => {
  const workflowPath = join(root, '.github', 'workflows', 'publish.yml');
  assert.ok(existsSync(workflowPath), 'tag publication workflow is missing');
  const workflow = readFileSync(workflowPath, 'utf8');
  assert.match(workflow, /tags:\s*\n\s*- ['"]v/);
  assert.match(workflow, /id-token:\s*write/);
  assert.match(workflow, /contents:\s*read/);
  assert.match(workflow, /environment:\s*npm/);
  assert.match(workflow, /release-version\.ts ci-verify/);
  assert.match(workflow, /npm@11\.6\.2/);
  assert.match(workflow, /npm@11\.6\.2 publish .*\.tgz/);
  assert.match(workflow, /HARNESS_RELEASE_WORKFLOW:\s*['"]1['"]/);
  assert.match(workflow, /pnpm run release:quality/);
  assert.doesNotMatch(workflow, /sbom/i);
  assert.doesNotMatch(workflow, /\+\s+--artifact/);
  assert.doesNotMatch(workflow, /NODE_AUTH_TOKEN|NPM_TOKEN|secrets\./);
});

test('release finalization rejects changelog edits because release notes live on GitHub', async () => {
  const { finalizeReleaseVersion } = await import('../../scripts/release/release-finalize.js');
  const { writeReleaseState } = await import('../../scripts/release/release-state.js');
  const fixture = temporaryDirectory();
  const directory = join(fixture, '.release');
  mkdirSync(directory);
  const fingerprint = currentFingerprint();
  writeFileSync(
    join(fixture, 'package.json'),
    `${JSON.stringify({ name: 'harnessmith', version: fingerprint.packageVersion })}\n`,
  );
  const artifact = join(directory, 'candidate.tgz');
  copyFileSync(candidateArtifact, artifact);
  chmodSync(artifact, 0o400);
  writeReleaseState(directory, {
    schemaVersion: 5,
    status: 'prepared',
    artifactPath: artifact,
    artifactSha256: fingerprint.packageArtifactSha256,
    packageVersion: fingerprint.packageVersion,
    preparedAt: '2026-08-24T12:00:00.000Z',
    preparedHead: 'a'.repeat(40),
    evaluation: {
      assurance: 'maintainer-attested-structure',
      coverageCount: Object.keys(fingerprint.scenarios).length,
      exactArtifactCoverageCount: Object.keys(fingerprint.scenarios).length,
      inheritedBehaviorCoverageCount: 0,
      inheritedFrom: [],
      evidence: {
        exact: Object.keys(fingerprint.scenarios).map((scenario) => `codex/${scenario}`),
        inherited: [],
        infraBlocked: [],
      },
      packageArtifactSha256: fingerprint.packageArtifactSha256,
      behaviorSha256: fingerprint.behaviorSha256,
      harnessVersion: fingerprint.harnessVersion,
      rulesSha256: fingerprint.rulesSha256,
      scenarios: fingerprint.scenarios,
      requiredHosts: ['codex'],
    },
  });
  const runner = (_executable: string, args: string[]) => ({
    status: elementAt(args, 0) === 'rev-parse' && args.includes('-q') ? 1 : 0,
    stdout:
      elementAt(args, 0) === 'status'
        ? ' M CHANGELOG.md\n'
        : elementAt(args, 0) === 'branch'
          ? 'main\n'
          : elementAt(args, 0) === 'rev-parse' && !args.includes('-q')
            ? `${'a'.repeat(40)}\n`
            : '',
    stderr: '',
  });

  assert.throws(
    () => finalizeReleaseVersion(runner, fixture),
    /Unexpected release worktree change: CHANGELOG\.md/,
  );
  assert.equal(existsSync(join(fixture, 'release-attestation.json')), false);
});

async function finalizeFixture() {
  const { writeReleaseState } = await import('../../scripts/release/release-state.js');
  const fixture = temporaryDirectory();
  const directory = join(fixture, '.release');
  mkdirSync(directory);
  const fingerprint = currentFingerprint();
  const preparedHead = 'a'.repeat(40);
  writeFileSync(
    join(fixture, 'package.json'),
    `${JSON.stringify({ name: 'harnessmith', version: fingerprint.packageVersion })}\n`,
  );
  const artifact = join(directory, 'candidate.tgz');
  copyFileSync(candidateArtifact, artifact);
  chmodSync(artifact, 0o400);
  writeReleaseState(directory, {
    schemaVersion: 5,
    status: 'prepared',
    artifactPath: artifact,
    artifactSha256: fingerprint.packageArtifactSha256,
    packageVersion: fingerprint.packageVersion,
    preparedAt: '2026-08-24T12:00:00.000Z',
    preparedHead,
    evaluation: {
      assurance: 'maintainer-attested-structure',
      coverageCount: Object.keys(fingerprint.scenarios).length,
      exactArtifactCoverageCount: Object.keys(fingerprint.scenarios).length,
      inheritedBehaviorCoverageCount: 0,
      inheritedFrom: [],
      evidence: {
        exact: Object.keys(fingerprint.scenarios).map((scenario) => `codex/${scenario}`),
        inherited: [],
        infraBlocked: [],
      },
      packageArtifactSha256: fingerprint.packageArtifactSha256,
      behaviorSha256: fingerprint.behaviorSha256,
      harnessVersion: fingerprint.harnessVersion,
      rulesSha256: fingerprint.rulesSha256,
      scenarios: fingerprint.scenarios,
      requiredHosts: ['codex'],
    },
  });
  return { directory, fixture, preparedHead };
}

function finalizeRunner({
  branch = 'main',
  head,
  tagExists = false,
  calls = [],
}: {
  branch?: string;
  head: string;
  tagExists?: boolean;
  calls?: string[][];
}) {
  return (_executable: string, args: string[]) => {
    calls.push(args);
    if (elementAt(args, 0) === 'status') return { status: 0, stdout: '', stderr: '' };
    if (elementAt(args, 0) === 'branch') return { status: 0, stdout: `${branch}\n`, stderr: '' };
    if (elementAt(args, 0) === 'rev-parse' && args.includes('-q')) {
      return { status: tagExists ? 0 : 1, stdout: '', stderr: '' };
    }
    if (elementAt(args, 0) === 'rev-parse') return { status: 0, stdout: `${head}\n`, stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
}

function assertNoFinalizeWritesOrMutations(fixture: string, calls: string[][]): void {
  assert.equal(existsSync(join(fixture, 'release-attestation.json')), false);
  assert.deepEqual(
    calls.filter((args) => ['add', 'commit', 'tag'].includes(elementAt(args, 0))),
    [],
  );
}

test('release finalization rejects a non-main checkout before any write or Git mutation', async () => {
  const { finalizeReleaseVersion } = await import('../../scripts/release/release-finalize.js');
  const { fixture, preparedHead } = await finalizeFixture();
  const calls: string[][] = [];

  assert.throws(
    () =>
      finalizeReleaseVersion(
        finalizeRunner({ branch: 'feature/release-test', head: preparedHead, calls }),
        fixture,
      ),
    /requires main/i,
  );
  assertNoFinalizeWritesOrMutations(fixture, calls);
});

test('release finalization rejects HEAD drift before any write or Git mutation', async () => {
  const { finalizeReleaseVersion } = await import('../../scripts/release/release-finalize.js');
  const { fixture } = await finalizeFixture();
  const calls: string[][] = [];

  assert.throws(
    () => finalizeReleaseVersion(finalizeRunner({ head: 'b'.repeat(40), calls }), fixture),
    /HEAD.*prepared|prepared.*HEAD/i,
  );
  assertNoFinalizeWritesOrMutations(fixture, calls);
});

test('release finalization rejects an existing tag before any write or Git mutation', async () => {
  const { finalizeReleaseVersion } = await import('../../scripts/release/release-finalize.js');
  const { fixture, preparedHead } = await finalizeFixture();
  const calls: string[][] = [];

  assert.throws(
    () =>
      finalizeReleaseVersion(
        finalizeRunner({ head: preparedHead, tagExists: true, calls }),
        fixture,
      ),
    /tag already exists/i,
  );
  assertNoFinalizeWritesOrMutations(fixture, calls);
});

test('release state reader rejects persisted state without preparedHead before finalization', async () => {
  const { finalizeReleaseVersion } = await import('../../scripts/release/release-finalize.js');
  const { directory, fixture, preparedHead } = await finalizeFixture();
  const statePath = join(directory, 'release-state.json');
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  delete state.preparedHead;
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
  const calls: string[][] = [];

  assert.throws(
    () => finalizeReleaseVersion(finalizeRunner({ head: preparedHead, calls }), fixture),
    /invalid release state structure/i,
  );
  assertNoFinalizeWritesOrMutations(fixture, calls);
});

test('release state reader rejects legacy schema versions and missing evaluation evidence', async () => {
  const { finalizeReleaseVersion } = await import('../../scripts/release/release-finalize.js');
  const { directory, fixture, preparedHead } = await finalizeFixture();
  const statePath = join(directory, 'release-state.json');
  const current = JSON.parse(readFileSync(statePath, 'utf8'));
  const calls: string[][] = [];
  const runner = finalizeRunner({ head: preparedHead, calls });

  for (const legacySchemaVersion of [3, 4]) {
    writeFileSync(
      statePath,
      `${JSON.stringify({ ...current, schemaVersion: legacySchemaVersion }, null, 2)}\n`,
    );
    assert.throws(
      () => finalizeReleaseVersion(runner, fixture),
      /invalid release state structure/i,
    );
  }
  const withoutEvidence = { ...current, evaluation: { ...current.evaluation } };
  delete withoutEvidence.evaluation.evidence;
  writeFileSync(statePath, `${JSON.stringify(withoutEvidence, null, 2)}\n`);
  assert.throws(() => finalizeReleaseVersion(runner, fixture), /invalid release state structure/i);
  assertNoFinalizeWritesOrMutations(fixture, calls);
});

test('release finalization is deterministic when resumed at the same prepared HEAD', async () => {
  const { finalizeReleaseVersion } = await import('../../scripts/release/release-finalize.js');
  const { fixture, preparedHead } = await finalizeFixture();
  const calls: string[][] = [];
  const runner = finalizeRunner({ head: preparedHead, calls });

  const first = finalizeReleaseVersion(runner, fixture);
  const firstAttestation = readFileSync(join(fixture, 'release-attestation.json'), 'utf8');
  const created = JSON.parse(firstAttestation) as { schemaVersion: number; evidence?: unknown };
  assert.equal(created.schemaVersion, 5);
  assert.ok(created.evidence);
  const second = finalizeReleaseVersion(runner, fixture);

  assert.deepEqual(second, first);
  assert.equal(readFileSync(join(fixture, 'release-attestation.json'), 'utf8'), firstAttestation);
});

test('release version git calls strip ambient GIT_DIR redirection', async () => {
  const { prepareReleaseVersion } = await import('../../scripts/release/release-version.js');
  const fixture = temporaryDirectory();
  mkdirSync(join(fixture, '.release'));
  writeFileSync(join(fixture, 'package.json'), '{"name":"fixture","version":"1.2.3"}\n');
  writeFileSync(join(fixture, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  const seen: Array<NodeJS.ProcessEnv | undefined> = [];
  const runner = (
    _executable: string,
    args: string[],
    options: { cwd: string; env?: NodeJS.ProcessEnv },
  ) => {
    seen.push(options.env);
    if (elementAt(args, 0) === 'status') return { status: 0, stdout: '', stderr: '' };
    if (elementAt(args, 0) === 'branch') return { status: 0, stdout: 'main\n', stderr: '' };
    if (elementAt(args, 0) === 'rev-parse')
      return { status: 0, stdout: `${'a'.repeat(40)}\n`, stderr: '' };
    if (elementAt(args, 0) === 'version') {
      writeFileSync(join(fixture, 'package.json'), '{"name":"fixture","version":"1.2.4"}\n');
      return { status: 0, stdout: 'v1.2.4\n', stderr: '' };
    }
    if (elementAt(args, 0) === 'pack') {
      writeFileSync(join(fixture, '.release', 'fixture-1.2.4.tgz'), 'candidate');
      return {
        status: 0,
        stdout: JSON.stringify([{ filename: 'fixture-1.2.4.tgz' }]),
        stderr: '',
      };
    }
    return { status: 0, stdout: '', stderr: '' };
  };

  prepareReleaseVersion(['patch'], runner, { root: fixture });

  assert.ok(seen.length > 0);
  for (const env of seen) {
    assert.ok(env);
    assert.equal(env.GIT_DIR, undefined);
    assert.equal(env.GIT_WORK_TREE, undefined);
    assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  }
});
