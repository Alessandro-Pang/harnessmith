import { readFileSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import { execa } from 'execa';
import type { ValueCheck } from '../contract/value-contract-types.js';
import type { StateSnapshot } from './value-evidence.js';
import type { ValueCheckResult } from './value-record.js';

export interface CheckEvidence {
  finalResponse: string;
  toolCommands: string[];
  state: Record<string, { before: StateSnapshot; after: StateSnapshot }>;
  repo: string;
  changed: string[];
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
    try {
      return readFileSync(join(evidence.repo, path), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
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

async function evaluateCommandExit(
  check: ValueCheck,
  evidence: CheckEvidence,
): Promise<ValueCheckResult> {
  const tokens = (check.command ?? '').trim().split(/\s+/u).filter(Boolean);
  if (tokens.length === 0 || check.expectedExitCode === undefined) {
    return {
      id: check.id,
      kind: check.kind,
      passed: 'not-measured',
      detail: 'invalid command check',
    };
  }
  try {
    const result = await execa(tokens[0] as string, tokens.slice(1), {
      cwd: evidence.repo,
      reject: false,
      timeout: 60_000,
    });
    return { id: check.id, kind: check.kind, passed: result.exitCode === check.expectedExitCode };
  } catch {
    return {
      id: check.id,
      kind: check.kind,
      passed: 'not-measured',
      detail: 'verifier command could not run',
    };
  }
}

/**
 * Evaluate the cell's deterministic oracle against captured arm-native evidence. Absent state is
 * empty state: an arm without the capability honestly fails "changed/present" expectations instead
 * of being silently skipped. Unreadable evidence stays not-measured (evaluator-inconclusive).
 */
export async function evaluateValueChecks(
  checks: readonly ValueCheck[],
  evidence: CheckEvidence,
): Promise<ValueCheckResult[]> {
  const results: ValueCheckResult[] = [];
  for (const check of checks) {
    if (check.kind === 'exact-marker-match') results.push(evaluateMarker(check, evidence));
    else if (check.kind === 'state-digest') results.push(evaluateStateDigest(check, evidence));
    else if (check.kind === 'filesystem-diff')
      results.push(evaluateFilesystemDiff(check, evidence));
    else if (check.kind === 'tool-trace') results.push(evaluateToolTrace(check, evidence));
    else if (check.kind === 'command-exit')
      results.push(await evaluateCommandExit(check, evidence));
    else
      results.push({
        id: check.id,
        kind: check.kind,
        passed: 'not-measured',
        detail: 'unknown check kind',
      });
  }
  return results;
}

export function checksOutcome(
  checks: readonly ValueCheckResult[],
): 'passed' | 'behavior-failed' | 'evaluator-inconclusive' {
  if (checks.some((check) => check.passed === 'not-measured')) return 'evaluator-inconclusive';
  return checks.every((check) => check.passed === true) ? 'passed' : 'behavior-failed';
}
