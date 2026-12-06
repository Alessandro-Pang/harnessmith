import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { caseFingerprint } from '../../contracts/case-fingerprints.js';
import { readMemoryEvaluationRecords } from '../../memory/reporting/memory-report.js';
import type {
  HostEvalAttemptResult,
  HostEvalScenarioResult,
  UnsupportedEvalAttemptResult,
} from '../../planning/eval-runner.js';
import { validateEvaluationRecords } from '../../records/eval-records.js';
import { toPosixPath } from '../../support/portable-path.js';
import type { EvaluationCase } from '../registry/eval-suite-registry.js';
import { scoreCaseRecord } from '../scoring/eval-case-scorer.js';
import { baseEvidenceKindsFor } from './eval-evidence-kinds.js';
import { promptRuleEvidenceKinds } from './eval-suite-prompt-rules.js';

export type SuiteArtifact = { path: string; sha256: string; bytes: number };
/** Suite cells: adapter attempts plus the suite-owned unsupported classification. */
export type SuiteAttemptResult = HostEvalAttemptResult | UnsupportedEvalAttemptResult;
export type SuiteScenarioResult = HostEvalScenarioResult<SuiteAttemptResult>;
export type SuiteCaseResult = SuiteScenarioResult & {
  recordRef?: string;
  recordSha256?: string;
  evidenceKinds?: string[];
  evidenceError?: string;
};
const digest = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');

/** Shared evidence layout: one directory per family/case/attempt, host-neutral. */
export function attemptDirectory(
  outputDir: string,
  entry: EvaluationCase,
  attempt: number,
): string {
  return join(outputDir, entry.family, entry.id.replaceAll(':', '--'), `attempt-${attempt}`);
}

export function readSuiteArtifact(root: string, path: string): Buffer {
  path = toPosixPath(path);
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (isAbsolute(path) || rel.startsWith('..') || isAbsolute(rel))
    throw new Error(`Evidence escapes suite: ${path}`);
  const stat = lstatSync(target);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024)
    throw new Error(`Evidence must be a bounded regular file: ${path}`);
  if (relative(realpathSync(root), realpathSync(target)).startsWith('..'))
    throw new Error(`Evidence symlink escapes suite: ${path}`);
  return readFileSync(target);
}

export function collectSuiteArtifacts(root: string): SuiteArtifact[] {
  const artifacts: SuiteArtifact[] = [];
  let total = 0;
  const visit = (directory: string, depth: number) => {
    if (depth > 8) throw new Error('Suite evidence exceeds depth limit');
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'suite-summary.json') continue;
      const target = join(directory, entry.name);
      if (entry.isDirectory()) visit(target, depth + 1);
      else {
        const path = toPosixPath(relative(root, target));
        const content = readSuiteArtifact(root, path);
        total += content.length;
        if (artifacts.length >= 10000 || total > 256 * 1024 * 1024)
          throw new Error('Suite evidence exceeds aggregate limit');
        artifacts.push({ path, sha256: digest(content), bytes: content.length });
      }
    }
  };
  visit(root, 0);
  return artifacts.sort((a, b) => a.path.localeCompare(b.path));
}

function recordPaths(root: string): string[] {
  return collectSuiteArtifacts(root)
    .filter((artifact) => ['run.json', 'result.json'].includes(basename(artifact.path)))
    .map((artifact) => artifact.path);
}

function evidenceKindsFor(entry: EvaluationCase, record: Record<string, unknown>): string[] {
  return [
    ...new Set([...baseEvidenceKindsFor(entry, record), ...promptRuleEvidenceKinds(entry, record)]),
  ].sort();
}

/**
 * Independent Evidence Rebind: re-reads the persisted case record, re-validates
 * it against the registry entry, candidate, and model, and recomputes evidence
 * kinds. The suite runner and the gate both call this; a HostAdapter result
 * alone can never produce a passing suite cell.
 */
export function bindCaseEvidence(
  root: string,
  entry: EvaluationCase,
  result: SuiteScenarioResult,
  candidateSha256: string,
  model: string,
  adapter: string,
): SuiteCaseResult {
  if (result.attempts === 0) return result;
  const directory = attemptDirectory(root, entry, result.attempts);
  // A declared inconclusive case without a Host attempt (for example,
  // unavailable forced-compaction instrumentation) intentionally has no run
  // record. Existing pending-judge evidence must still be rebound and scored.
  if (result.outcome === 'evaluator-inconclusive' && !existsSync(directory)) return result;
  try {
    if (!existsSync(directory)) throw new Error('case evidence directory is missing');
    const records = recordPaths(directory);
    const recordPath = records[0];
    if (records.length !== 1 || !recordPath)
      throw new Error('case requires exactly one final run record');
    const recordRef = toPosixPath(relative(root, join(directory, recordPath)));
    const bytes = readSuiteArtifact(root, recordRef);
    const record = JSON.parse(bytes.toString('utf8'));
    const outcome = entry.family === 'behavior' ? record.verdict?.outcome : record.outcome;
    const id = record.scenarioId ?? record.id;
    if (id !== entry.sourceId || outcome !== result.outcome)
      throw new Error('child summary and evidence record disagree');
    if (entry.family === 'behavior') validateEvaluationRecords({ runsDirectory: directory });
    if (entry.family === 'memory') {
      readMemoryEvaluationRecords(directory);
      if (record.promptVariant !== entry.promptVariant)
        throw new Error('memory prompt variant mismatch');
      const forbiddenContract = record.stateEvidence?.forbiddenContract;
      const forbiddenContractFailed =
        forbiddenContract?.outcome === 'failed' || forbiddenContract?.criticalForbidden === true;
      if (
        (forbiddenContractFailed &&
          (record.criticalForbidden !== true || record.outcome !== 'behavior-failed')) ||
        (record.criticalForbidden === true && record.outcome === 'passed')
      )
        throw new Error('forbidden repository changes cannot enter a passing Memory suite record');
    }
    const candidate = record.subject?.packageArtifactSha256 ?? record.candidateSha256;
    if (
      candidate !== candidateSha256 ||
      record.host?.model !== model ||
      record.host?.adapter !== adapter
    ) {
      throw new Error('case record candidate, model, or Host adapter mismatch');
    }
    const expectedCaseFingerprint = caseFingerprint(entry.id);
    const actualCaseFingerprint =
      entry.family === 'behavior'
        ? record.subject?.scenarioSha256
        : entry.family === 'memory'
          ? record.subject?.caseSha256
          : record.caseSha256;
    if (actualCaseFingerprint !== expectedCaseFingerprint) {
      throw new Error('case record is not bound to the current full-case fingerprint');
    }
    const recordDirectory = dirname(join(directory, recordPath));
    const scoredOutcome = scoreCaseRecord(entry, record, (path) =>
      readSuiteArtifact(root, toPosixPath(relative(root, join(recordDirectory, path)))),
    );
    if (scoredOutcome !== outcome || scoredOutcome !== result.outcome) {
      throw new Error('independent case scorer disagrees with the Adapter or evidence record');
    }
    const evidenceKinds = evidenceKindsFor(entry, record);
    return {
      ...result,
      outcome: scoredOutcome,
      recordRef,
      recordSha256: digest(bytes),
      evidenceKinds,
    };
  } catch (error) {
    const evidenceError = error instanceof Error ? error.message : String(error);
    // Missing evidence after transport/time exhaustion remains an infrastructure result.
    return result.outcome.startsWith('infra-')
      ? { ...result, evidenceError }
      : { ...result, outcome: 'evaluator-failed', termination: 'evaluator-failure', evidenceError };
  }
}
