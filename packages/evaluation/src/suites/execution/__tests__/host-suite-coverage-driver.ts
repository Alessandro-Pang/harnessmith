/**
 * Coverage driver for host-suite-executor, eval-suite-options,
 * eval-suite-judge-artifacts, and contracts/eval-suite-judge. Runs the unified
 * suite through the deterministic mock Claude adapter and local calibration
 * fixtures; no real model, network, or repository git.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeCandidateTarball } from '../../../__tests__/tarball-fixture.js';
import { mockClaudeAdapter } from '../../../adapters/claude/__tests__/claude-suite-mock.js';
import type { HostAdapter } from '../../../adapters/host-adapter.js';
import { verifySuiteJudgeEvidence } from '../../../contracts/eval-suite-judge.js';
import { evaluationFingerprint, repositoryRoot } from '../../../records/eval-fingerprint.js';
import {
  defaultHeldOutSetPath,
  defaultRubricPath,
  readCalibrationSet,
  readRubric,
} from '../../../scoring/model/calibration.js';
import {
  computeJudgeBinding,
  semanticJudgeModelParameters,
} from '../../../scoring/model/judge-binding.js';
import { defaultMetaEvalPolicy, runJudgeMetaEvaluation } from '../../../scoring/model/meta-eval.js';
import type { JudgeOutcome } from '../../../scoring/model/semantic-judge.js';
import type { SuiteCaseResult } from '../../evidence/eval-suite-evidence.js';
import {
  persistSuiteJudgeEvidence,
  suiteNeedsJudgeEvidence,
} from '../../scoring/eval-suite-judge-artifacts.js';
import { requireSuiteCandidate, validateHostSuiteOptions } from '../eval-suite-options.js';
import { executeHostSuite } from '../host-suite-executor.js';

const work = mkdtempSync(join(tmpdir(), 'kyrbis-host-suite-cov-'));
const packageArtifact = join(work, 'candidate.tgz');
writeCandidateTarball(packageArtifact, repositoryRoot);
const expectedPackageSha256 = evaluationFingerprint(packageArtifact).packageArtifactSha256;
const baseRaw = {
  packageArtifact,
  expectedPackageSha256,
  model: 'claude-sonnet-4-6',
  outputDir: join(work, 'unused'),
  concurrency: '2',
  scenarioBudgetMs: '900000',
  matrixBudgetMs: '3600000',
  maxOutputBytes: '1048576',
};
const judgeKeys = [
  'KYRBIS_JUDGE_META_REPORT',
  'KYRBIS_JUDGE_VERDICTS',
  'KYRBIS_JUDGE_SET',
  'KYRBIS_JUDGE_RUBRIC',
] as const;
const savedEnv = Object.fromEntries(judgeKeys.map((k) => [k, process.env[k]]));
const clearJudgeEnv = () => {
  for (const k of judgeKeys) delete process.env[k];
};

try {
  // --- eval-suite-options validation ---------------------------------------
  assert.equal(validateHostSuiteOptions(baseRaw).selection, 'full');
  assert.equal(validateHostSuiteOptions({ ...baseRaw, selection: 'core' }).selection, 'core');
  assert.throws(
    () => validateHostSuiteOptions({ ...baseRaw, selection: 'bogus' }),
    /selection must be full or core/u,
  );
  assert.throws(() => validateHostSuiteOptions({ ...baseRaw, concurrency: '9' }), /concurrency/u);
  assert.throws(
    () => validateHostSuiteOptions({ ...baseRaw, expectedPackageSha256: 'xyz' }),
    /SHA-256/u,
  );
  assert.throws(() => validateHostSuiteOptions({ ...baseRaw, model: '  ' }), /non-empty/u);
  assert.throws(
    () => validateHostSuiteOptions({ ...baseRaw, packageArtifact: 'relative.tgz' }),
    /absolute/u,
  );
  assert.throws(() => validateHostSuiteOptions({ ...baseRaw, outputDir: 'relative' }), /absolute/u);
  const { packageArtifact: _pa, ...missingArtifact } = baseRaw;
  assert.throws(() => validateHostSuiteOptions(missingArtifact), /packageArtifact is required/u);

  // --- requireSuiteCandidate -----------------------------------------------
  const existingDir = join(work, 'existing');
  mkdirSync(existingDir);
  assert.throws(
    () => requireSuiteCandidate({ ...validateHostSuiteOptions(baseRaw), outputDir: existingDir }),
    /must not already exist/u,
  );
  assert.throws(
    () =>
      requireSuiteCandidate({
        ...validateHostSuiteOptions(baseRaw),
        expectedPackageSha256: '0'.repeat(64),
        outputDir: join(work, 'new'),
      }),
    /SHA-256 mismatch/u,
  );

  // --- executeHostSuite through the mock adapter ---------------------------
  const fullOptions = { ...validateHostSuiteOptions(baseRaw), outputDir: join(work, 'suite-full') };
  const fullSummary = await executeHostSuite(mockClaudeAdapter(), fullOptions);
  assert.equal(fullSummary.schemaVersion, 3);
  assert.equal(fullSummary.selection?.mode, 'full');
  assert.equal(fullSummary.result, 'inconclusive');
  assert.ok(fullSummary.results.length > 0);
  assert.ok(fullSummary.artifacts.length > 0);

  const coreOptions = {
    ...validateHostSuiteOptions({ ...baseRaw, selection: 'core' }),
    outputDir: join(work, 'suite-core'),
  };
  const coreSummary = await executeHostSuite(mockClaudeAdapter(), coreOptions);
  assert.equal(coreSummary.selection?.mode, 'core');

  // probe unavailable fails closed
  const unavailable: HostAdapter = {
    ...mockClaudeAdapter(),
    probe: async () => ({ available: false, reason: 'gone' }),
  };
  await assert.rejects(
    () => executeHostSuite(unavailable, { ...fullOptions, outputDir: join(work, 'suite-unavail') }),
    /is unavailable: gone/u,
  );
  // prepare/dispose are invoked
  let prepared = 0;
  let disposed = 0;
  const spy: HostAdapter = {
    ...mockClaudeAdapter(),
    prepare: () => {
      prepared += 1;
    },
    dispose: () => {
      disposed += 1;
    },
  };
  await executeHostSuite(spy, { ...fullOptions, outputDir: join(work, 'suite-spy') });
  assert.equal(prepared, 1);
  assert.equal(disposed, 1);

  // --- suiteNeedsJudgeEvidence ---------------------------------------------
  assert.equal(suiteNeedsJudgeEvidence([]), false);
  assert.equal(
    suiteNeedsJudgeEvidence([
      { scenarioId: 'reasoning:reasoning-no-mode-negative', outcome: 'passed' } as never,
    ]),
    false,
  );
  assert.equal(
    suiteNeedsJudgeEvidence([
      { scenarioId: 'reasoning:reasoning-evidence-update', outcome: 'passed' } as never,
    ]),
    true,
  );
  assert.equal(
    suiteNeedsJudgeEvidence([
      { scenarioId: 'reasoning:reasoning-evidence-update', outcome: 'behavior-failed' } as never,
    ]),
    false,
  );
  assert.equal(
    suiteNeedsJudgeEvidence([{ scenarioId: 'memory:x:0', outcome: 'passed' } as never]),
    false,
  );

  // --- persistSuiteJudgeEvidence -------------------------------------------
  clearJudgeEnv();
  const judgeResults: SuiteCaseResult[] = [
    {
      scenarioId: 'reasoning:reasoning-evidence-update',
      outcome: 'passed',
      termination: 'completed',
      attempts: 1,
      transportFailures: 0,
    },
  ];
  assert.throws(
    () => persistSuiteJudgeEvidence(join(work, 'judge-missing'), judgeResults),
    /requires meta report and verdict evidence/u,
  );
  assert.equal(persistSuiteJudgeEvidence(join(work, 'judge-none'), []), undefined);

  const set = { ...readCalibrationSet(defaultHeldOutSetPath), synthetic: false };
  const rubric = readRubric(defaultRubricPath);
  const verdicts = Object.fromEntries(set.cases.map((c) => [c.id, c.humanLabel])) as Record<
    string,
    JudgeOutcome
  >;
  const binding = computeJudgeBinding({
    set,
    rubric,
    model: 'gpt-5.6-sol',
    parameters: semanticJudgeModelParameters,
  });
  const report = runJudgeMetaEvaluation(set, verdicts, defaultMetaEvalPolicy, {
    rubric,
    verdictBinding: binding,
  });
  const setPath = join(work, 'set.json');
  const reportPath = join(work, 'report.json');
  const verdictsPath = join(work, 'verdicts.json');
  writeFileSync(setPath, JSON.stringify(set));
  writeFileSync(reportPath, JSON.stringify(report));
  writeFileSync(verdictsPath, JSON.stringify({ binding, verdicts }));
  process.env.KYRBIS_JUDGE_SET = setPath;
  process.env.KYRBIS_JUDGE_META_REPORT = reportPath;
  process.env.KYRBIS_JUDGE_VERDICTS = verdictsPath;
  const suiteDir = join(work, 'judge-suite');
  const judgeEvidence = persistSuiteJudgeEvidence(suiteDir, judgeResults);
  assert.ok(judgeEvidence);
  clearJudgeEnv();

  // readJudgeSource rejects symlinks / directories / oversize via persist
  const linkDir = join(work, 'judge-link');
  mkdirSync(linkDir, { recursive: true });
  symlinkSync(reportPath, join(work, 'report-link.json'));
  process.env.KYRBIS_JUDGE_META_REPORT = join(work, 'report-link.json');
  process.env.KYRBIS_JUDGE_VERDICTS = verdictsPath;
  assert.throws(() => persistSuiteJudgeEvidence(linkDir, judgeResults), /bounded regular file/u);
  clearJudgeEnv();

  // --- verifySuiteJudgeEvidence --------------------------------------------
  const summary = { host: { model: 'gpt-5.6-sol' }, results: judgeResults, judgeEvidence } as never;
  verifySuiteJudgeEvidence(summary, suiteDir);
  assert.throws(
    () =>
      verifySuiteJudgeEvidence({ host: { model: 'm' }, results: judgeResults } as never, suiteDir),
    /artifacts are missing/u,
  );
  // deterministic negative needs no calibration
  verifySuiteJudgeEvidence(
    {
      host: { model: 'm' },
      results: [{ scenarioId: 'reasoning:reasoning-no-mode-negative', outcome: 'passed' }],
    } as never,
    suiteDir,
  );
  // tampered artifact digest
  const tamperedDir = join(work, 'judge-tampered');
  const tamperedEvidence = persistSuiteJudgeEvidenceFresh(tamperedDir);
  writeFileSync(
    join(tamperedDir, 'judge/meta-report.json'),
    JSON.stringify({ ...report, synthetic: true }),
  );
  assert.throws(
    () =>
      verifySuiteJudgeEvidence(
        {
          host: { model: 'gpt-5.6-sol' },
          results: judgeResults,
          judgeEvidence: tamperedEvidence,
        } as never,
        tamperedDir,
      ),
    /digest mismatch|calibration evidence is invalid/u,
  );
  // invalid verdict evidence shape
  const badVerdictDir = join(work, 'judge-bad-verdict');
  const badEvidence = persistSuiteJudgeEvidenceFresh(badVerdictDir);
  writeFileSync(
    join(badVerdictDir, 'judge/verdicts.json'),
    JSON.stringify({ verdicts: 'nope', binding }),
  );
  assert.throws(
    () =>
      verifySuiteJudgeEvidence(
        {
          host: { model: 'gpt-5.6-sol' },
          results: judgeResults,
          judgeEvidence: badEvidence,
        } as never,
        badVerdictDir,
      ),
    /calibration evidence is invalid/u,
  );

  function persistSuiteJudgeEvidenceFresh(dir: string) {
    process.env.KYRBIS_JUDGE_SET = setPath;
    process.env.KYRBIS_JUDGE_META_REPORT = reportPath;
    process.env.KYRBIS_JUDGE_VERDICTS = verdictsPath;
    const evidence = persistSuiteJudgeEvidence(dir, judgeResults);
    clearJudgeEnv();
    return evidence;
  }
} finally {
  for (const k of judgeKeys) {
    const value = savedEnv[k];
    if (value === undefined) delete process.env[k];
    else process.env[k] = value;
  }
  rmSync(work, { recursive: true, force: true });
}

process.stdout.write('OK host-suite-coverage\n');
