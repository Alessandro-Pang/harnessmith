import { existsSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { ProjectSnapshot, Runtime, TaskStatus } from '../../types.js';
import { listFiles } from '../filesystem/file-discovery.js';
import { centralProjectTaskRoot } from '../memory/project/central-store.js';
import { resolveProjectMemoryContext } from '../memory/project/project-memory-context.js';
import type { taskSummary } from '../task/task-model.js';
import { taskPath } from '../task/task-store.js';
import { tallyTaskCandidates } from './bootstrap-task-classify.js';

/**
 * Bounded Task guidance read (design §4.1/WP3). The ledger-count cap
 * (`bootstrapBriefTaskLedgerLimit`/`bootstrapFullTaskLedgerLimit`) bounds the
 * ACTIVE summaries returned, not the classification reads: closed, foreign and
 * oversized ledgers never consume an active summary slot. Every candidate is
 * classified within the hard shared byte budget (`bootstrapTaskLedgerByteLimit`)
 * and discovery limit; candidates the byte budget cannot fit are counted as
 * `unread` and disclosed, never silently dropped. Ledgers live only in the
 * independent central Task root (`projects/<id>/tasks`), never under the Memory
 * root or a checkout-local `.agent-docs`. The shared project snapshot is passed
 * in so the workspace digest is computed once and reused for acceptance
 * freshness, instead of `readTask` recomputing a snapshot per ledger.
 */
export const bootstrapBriefTaskLedgerLimit = 4;
export const bootstrapFullTaskLedgerLimit = 32;
export const bootstrapTaskLedgerByteLimit = 1024 * 1024;
const bootstrapTaskDiscoveryLimit = 256;
const nextActionCharacterLimit = 512;

interface BootstrapTaskAcceptanceSummary {
  total: number;
  passed: number;
  pending: number;
  failed: number;
  inconclusive: number;
  stale: number;
}

type BootstrapTaskEvidenceFreshness = 'fresh' | 'stale' | 'none';

export interface BootstrapTaskSummary {
  id: string;
  status: TaskStatus;
  nextAction: string;
  acceptanceSummary: BootstrapTaskAcceptanceSummary;
  evidenceFreshness: BootstrapTaskEvidenceFreshness;
}

export interface BootstrapTaskRead {
  state: 'ok' | 'skipped' | 'inconclusive';
  summaries: BootstrapTaskSummary[];
  /** Total ledger candidates discovered in the central Task root. */
  discovered: number;
  /** Active (pending/in_progress/blocked) ledgers belonging to this checkout. */
  active: number;
  /** Closed (complete/superseded) ledgers read; never summarized. */
  closed: number;
  /** Ledgers bound to a different checkout; skipped without failing this one. */
  foreign: number;
  /** Candidates not read because the shared byte budget could not fit them. */
  unread: number;
  /** Active ledgers beyond the summary cap; the only source of omitted.activeTasks. */
  omittedActive: number;
  ledgersRead: number;
  ledgerBytesRead: number;
  budgetExhausted: boolean;
}

function acceptanceSummaryOf(
  acceptance: ReturnType<typeof taskSummary>['acceptance'],
): BootstrapTaskAcceptanceSummary {
  const summary: BootstrapTaskAcceptanceSummary = {
    total: acceptance.length,
    passed: 0,
    pending: 0,
    failed: 0,
    inconclusive: 0,
    stale: 0,
  };
  for (const criterion of acceptance) {
    summary[criterion.status] += 1;
    if (criterion.status === 'passed' && criterion.stale) summary.stale += 1;
  }
  return summary;
}

function evidenceFreshnessOf(
  acceptance: ReturnType<typeof taskSummary>['acceptance'],
): BootstrapTaskEvidenceFreshness {
  const passed = acceptance.filter((criterion) => criterion.status === 'passed');
  if (passed.length === 0) return 'none';
  return passed.some((criterion) => criterion.stale) ? 'stale' : 'fresh';
}

function projectSummary(value: ReturnType<typeof taskSummary>): BootstrapTaskSummary {
  const nextAction =
    value.nextAction.length > nextActionCharacterLimit
      ? `${value.nextAction.slice(0, nextActionCharacterLimit)}…`
      : value.nextAction;
  return {
    id: value.id,
    status: value.status,
    nextAction,
    acceptanceSummary: acceptanceSummaryOf(value.acceptance),
    evidenceFreshness: evidenceFreshnessOf(value.acceptance),
  };
}

interface TaskCandidate {
  id: string;
  path: string;
  mtimeMs: number;
  size: number;
}

function discoverCandidates(working: string, root: string, memoryRoot: string): TaskCandidate[] {
  const files = listFiles(working, {
    maxDepth: 2,
    maxEntries: bootstrapTaskDiscoveryLimit,
  }).filter((path) => basename(path) === 'task.json');
  const candidates: TaskCandidate[] = [];
  for (const path of files) {
    const id = basename(dirname(path));
    const canonical = taskPath(root, id, memoryRoot);
    const stat = statSync(canonical);
    candidates.push({ id, path: canonical, mtimeMs: stat.mtimeMs, size: stat.size });
  }
  // Stable selection order: most recently touched ledger first, id as tiebreak.
  return candidates.sort(
    (left, right) => right.mtimeMs - left.mtimeMs || left.id.localeCompare(right.id),
  );
}

export function readBootstrapTasks(
  runtime: Runtime,
  snapshot: ProjectSnapshot,
  reasons: string[],
  ledgerLimit: number,
): BootstrapTaskRead {
  const empty: BootstrapTaskRead = {
    state: 'ok',
    summaries: [],
    discovered: 0,
    active: 0,
    closed: 0,
    foreign: 0,
    unread: 0,
    omittedActive: 0,
    ledgersRead: 0,
    ledgerBytesRead: 0,
    budgetExhausted: false,
  };
  const context = resolveProjectMemoryContext(runtime, snapshot.root);
  if (context.resolution === 'conflict') {
    reasons.push('Active tasks inconclusive: the central project context is conflict');
    return { ...empty, state: 'inconclusive' };
  }
  // Without a bound central identity there is no central Task store; a
  // checkout-local `.agent-docs` is never read as a Task fallback.
  if (context.resolution !== 'bound' || !context.projectId) {
    return { ...empty, state: 'skipped' };
  }
  const taskRoot = centralProjectTaskRoot(runtime, context.projectId);
  const working = join(taskRoot, 'working');
  if (!existsSync(working)) return empty;

  let candidates: TaskCandidate[];
  try {
    candidates = discoverCandidates(working, snapshot.root, taskRoot);
  } catch (error) {
    reasons.push(`Active tasks inconclusive: ${String(error)}`);
    return { ...empty, state: 'inconclusive' };
  }

  const tally = tallyTaskCandidates(candidates, snapshot, bootstrapTaskLedgerByteLimit, reasons);
  const active = tally.activeSummaries.length;
  const summaries = tally.activeSummaries.slice(0, ledgerLimit).map(projectSummary);
  const omittedActive = active - summaries.length;
  let budgetExhausted = false;
  if (tally.unread > 0) {
    budgetExhausted = true;
    reasons.push(
      `Task ledger budget-exhausted: ${candidates.length} discovered, ${tally.ledgersRead} read, ${tally.unread} unread (byte budget ${bootstrapTaskLedgerByteLimit})`,
    );
  }
  if (omittedActive > 0) {
    budgetExhausted = true;
    reasons.push(
      `Task ledger budget-exhausted: ${active} active, ${summaries.length} summarized (limit ${ledgerLimit})`,
    );
  }
  return {
    state: tally.inconclusive ? 'inconclusive' : 'ok',
    summaries,
    discovered: candidates.length,
    active,
    closed: tally.closed,
    foreign: tally.foreign,
    unread: tally.unread,
    omittedActive,
    ledgersRead: tally.ledgersRead,
    ledgerBytesRead: tally.ledgerBytesRead,
    budgetExhausted,
  };
}
