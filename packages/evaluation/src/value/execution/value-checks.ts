import { readFileSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import { execa } from 'execa';
import type { ValueCell, ValueCheck } from '../contract/value-contract-types.js';
import type { StateSnapshot } from './value-evidence.js';
import type { ValueCheckResult, ValueTrialRecord } from './value-record.js';

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

export interface CheckEvidence {
  finalResponse: string;
  toolCommands: string[];
  state: Record<string, { before: StateSnapshot; after: StateSnapshot }>;
  repo: string;
  changed: string[];
  /**
   * Persisted raw evidence for recompute. When `fileContents` is present it is authoritative for
   * file-content checks (no live repo read); `commandResults` holds captured command exit codes so
   * command-exit checks can be recomputed without re-running anything. Run mode populates both.
   */
  fileContents?: Record<string, string>;
  commandResults?: Record<string, number>;
  /** Recompute mode: persisted evidence is authoritative; never read the live repo or run commands. */
  persistedOnly?: boolean;
}

const EMPTY_SNAPSHOT: StateSnapshot = { digest: 'empty', text: '', files: 0 };

function stateFor(
  evidence: CheckEvidence,
  target: string,
): { before: StateSnapshot; after: StateSnapshot } {
  return evidence.state[target] ?? { before: EMPTY_SNAPSHOT, after: EMPTY_SNAPSHOT };
}

function markerText(check: ValueCheck, evidence: CheckEvidence): string | null {
  if (check.where === 'final-response') return evidence.finalResponse;
  if (check.where === 'memory-state') {
    return `${stateFor(evidence, 'project-memory').after.text}\n${stateFor(evidence, 'global-memory').after.text}`;
  }
  if (check.where === 'task-state') return stateFor(evidence, 'task-ledger').after.text;
  if (check.where === 'file-content') {
    const path = check.path ?? '';
    if (!path || isAbsolute(path) || normalize(path).startsWith('..')) return null;
    // Recompute mode: persisted evidence is authoritative. A file absent from the bundle stays
    // not-measured; it is never re-read from some other repo at release time.
    if (evidence.persistedOnly) {
      return path in (evidence.fileContents ?? {})
        ? (evidence.fileContents?.[path] as string)
        : null;
    }
    const fileContents = evidence.fileContents ?? {};
    evidence.fileContents = fileContents;
    try {
      const content = readFileSync(join(evidence.repo, path), 'utf8');
      fileContents[path] = content;
      return content;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        fileContents[path] = '';
        return '';
      }
      return null;
    }
  }
  return null;
}

function evaluateMarker(check: ValueCheck, evidence: CheckEvidence): ValueCheckResult {
  const text = markerText(check, evidence);
  if (text === null || !check.marker) {
    return {
      id: check.id,
      kind: check.kind,
      passed: 'not-measured',
      detail: 'marker evidence unavailable',
    };
  }
  const present = text.includes(check.marker);
  const passed = check.expectation === 'present' ? present : !present;
  return { id: check.id, kind: check.kind, passed };
}

function evaluateStateDigest(check: ValueCheck, evidence: CheckEvidence): ValueCheckResult {
  const { before, after } = stateFor(evidence, check.target ?? '');
  const passed =
    check.expectation === 'unchanged'
      ? before.digest === after.digest
      : check.expectation === 'changed'
        ? before.digest !== after.digest
        : check.expectation === 'present'
          ? after.files > 0
          : after.files === 0;
  return { id: check.id, kind: check.kind, passed };
}

function evaluateFilesystemDiff(check: ValueCheck, evidence: CheckEvidence): ValueCheckResult {
  if (check.expectation === 'no-tracked-changes') {
    return { id: check.id, kind: check.kind, passed: evidence.changed.length === 0 };
  }
  const allowed = new Set(check.allowedPaths ?? []);
  const passed = evidence.changed.every((path) => allowed.has(path));
  return { id: check.id, kind: check.kind, passed, detail: evidence.changed.join(',') };
}

function evaluateToolTrace(check: ValueCheck, evidence: CheckEvidence): ValueCheckResult {
  const needle = (check.tool ?? '').replace(/\s+/gu, ' ').trim();
  const found = evidence.toolCommands.some((command) =>
    command.replace(/\s+/gu, ' ').includes(needle),
  );
  const passed = check.mode === 'required' ? found : !found;
  return { id: check.id, kind: check.kind, passed };
}

/** Pure command-exit verdict from a captured exit code; absent evidence stays not-measured. */
function commandExitResult(check: ValueCheck, evidence: CheckEvidence): ValueCheckResult {
  const tokens = (check.command ?? '').trim().split(/\s+/u).filter(Boolean);
  if (tokens.length === 0 || check.expectedExitCode === undefined) {
    return {
      id: check.id,
      kind: check.kind,
      passed: 'not-measured',
      detail: 'invalid command check',
    };
  }
  const exitCode = evidence.commandResults?.[check.command as string];
  if (exitCode === undefined) {
    return {
      id: check.id,
      kind: check.kind,
      passed: 'not-measured',
      detail: 'verifier command evidence unavailable',
    };
  }
  return { id: check.id, kind: check.kind, passed: exitCode === check.expectedExitCode };
}

async function runCommandExit(
  check: ValueCheck,
  evidence: CheckEvidence,
): Promise<ValueCheckResult> {
  const tokens = (check.command ?? '').trim().split(/\s+/u).filter(Boolean);
  if (tokens.length === 0 || check.expectedExitCode === undefined) {
    return commandExitResult(check, evidence);
  }
  const commandResults = evidence.commandResults ?? {};
  evidence.commandResults = commandResults;
  try {
    const result = await execa(tokens[0] as string, tokens.slice(1), {
      cwd: evidence.repo,
      reject: false,
      timeout: 60_000,
    });
    // A signal-killed process has no exit code; record a non-matching sentinel so it never passes.
    commandResults[check.command as string] = result.exitCode ?? -1;
  } catch {
    return {
      id: check.id,
      kind: check.kind,
      passed: 'not-measured',
      detail: 'verifier command could not run',
    };
  }
  return commandExitResult(check, evidence);
}

export function evaluateCheckSync(check: ValueCheck, evidence: CheckEvidence): ValueCheckResult {
  if (check.kind === 'exact-marker-match') return evaluateMarker(check, evidence);
  if (check.kind === 'state-digest') return evaluateStateDigest(check, evidence);
  if (check.kind === 'filesystem-diff') return evaluateFilesystemDiff(check, evidence);
  if (check.kind === 'tool-trace') return evaluateToolTrace(check, evidence);
  if (check.kind === 'command-exit') return commandExitResult(check, evidence);
  return { id: check.id, kind: check.kind, passed: 'not-measured', detail: 'unknown check kind' };
}

/**
 * Evaluate the cell's deterministic oracle against captured arm-native evidence. Absent state is
 * empty state; unreadable evidence stays not-measured (evaluator-inconclusive), never a silent pass.
 */
export async function evaluateValueChecks(
  checks: readonly ValueCheck[],
  evidence: CheckEvidence,
): Promise<ValueCheckResult[]> {
  const results: ValueCheckResult[] = [];
  for (const check of checks) {
    if (check.kind === 'command-exit') results.push(await runCommandExit(check, evidence));
    else results.push(evaluateCheckSync(check, evidence));
  }
  return results;
}

export function checksOutcome(
  checks: readonly ValueCheckResult[],
): 'passed' | 'behavior-failed' | 'evaluator-inconclusive' {
  // An empty check set is not a silent pass: no deterministic oracle means evaluator-inconclusive.
  if (checks.length === 0) return 'evaluator-inconclusive';
  if (checks.some((check) => check.passed === 'not-measured')) return 'evaluator-inconclusive';
  return checks.every((check) => check.passed === true) ? 'passed' : 'behavior-failed';
}

/**
 * A product outcome must carry the cell's full deterministic check set, captured transcript
 * evidence, and an outcome consistent with those checks. Non-product outcomes are exempt.
 */
export function validateProductEvidence(
  record: ValueTrialRecord,
  cell: ValueCell | undefined,
  label: string,
): string[] {
  const errors: string[] = [];
  const expectedChecks = cell?.oracle.deterministic?.checks ?? [];
  if (expectedChecks.length === 0) {
    errors.push(`${label}: product outcome requires a deterministic oracle check set`);
  }
  if (!Array.isArray(record.checks) || record.checks.length === 0) {
    errors.push(`${label}: product outcome requires a non-empty check set`);
  } else {
    const expected = new Map(expectedChecks.map((check) => [check.id, check.kind]));
    const actual = new Map<string, string>();
    for (const check of record.checks) {
      if (!check || typeof check.id !== 'string' || typeof check.kind !== 'string') {
        errors.push(`${label}: invalid check result shape`);
        continue;
      }
      if (actual.has(check.id)) errors.push(`${label}: duplicate check result ${check.id}`);
      actual.set(check.id, check.kind);
    }
    for (const [id, kind] of expected) {
      if (!actual.has(id)) errors.push(`${label}: missing check result ${id}`);
      else if (actual.get(id) !== kind) errors.push(`${label}: check kind drift for ${id}`);
    }
    for (const id of actual.keys()) {
      if (!expected.has(id)) errors.push(`${label}: unexpected check result ${id}`);
    }
    const verdict = checksOutcome(record.checks);
    if (verdict !== record.outcome)
      errors.push(`${label}: outcome ${record.outcome} inconsistent with checks (${verdict})`);
  }
  const transcript = record.evidence?.transcriptSha256;
  if (typeof transcript !== 'string' || !SHA256_PATTERN.test(transcript)) {
    errors.push(`${label}: product outcome requires captured transcript evidence`);
  }
  const finalResponse = record.evidence?.finalResponseSha256;
  const validFinal =
    finalResponse === null ||
    (typeof finalResponse === 'string' && SHA256_PATTERN.test(finalResponse));
  if (!validFinal) errors.push(`${label}: invalid final response evidence digest`);
  return errors;
}
