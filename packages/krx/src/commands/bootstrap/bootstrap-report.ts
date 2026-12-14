import {
  type BootstrapMemoryRead,
  type BootstrapMetadata,
  type BootstrapRecommendation,
  type BootstrapState,
  bootstrapMemoryBodyByteLimit,
  bootstrapMemoryCandidateRowLimit,
} from '../../lib/bootstrap/bootstrap-memory.js';
import {
  type BootstrapTaskRead,
  type BootstrapTaskSummary,
  bootstrapTaskLedgerByteLimit,
} from '../../lib/bootstrap/bootstrap-tasks.js';
import type { DocumentationIntent } from '../../lib/documentation/docs-routing.js';
import type { RelevanceContext } from '../../lib/memory/storage/storage-query.js';
import {
  type ProjectSnapshotBudgetResult,
  statusRawByteLimit,
} from '../../lib/workspace/project-snapshot.js';
import type { BootstrapRouteSummary } from './bootstrap-route.js';

/** Brief output hard budget (design §4.1): 32 KiB UTF-8 and 400 lines. */
export const bootstrapBriefOutputByteLimit = 32 * 1024;
export const bootstrapBriefOutputLineLimit = 400;
/** Full is a separate, explicit, likewise bounded diagnostic path. */
const bootstrapFullOutputByteLimit = 256 * 1024;
const bootstrapFullOutputLineLimit = 4000;

type BootstrapDetail = 'brief' | 'full';

interface BootstrapProjectSummary {
  root: string;
  branch: string | null;
  head: string | null;
  dirty: boolean | null;
  workspaceDigest: string | null;
  statusCount: number;
}

interface BootstrapMemoryRecommendationProjection {
  reference: string;
  reasonCodes: BootstrapRecommendation['reasonCodes'];
  requiresReverification: boolean;
}

interface BootstrapScan {
  maxMetadata: number;
  maxTasks: number;
  maxRecommendations: number;
  maxOutputBytes: number;
  maxOutputLines: number;
  discoveredMetadata: number;
  discoveredTasks: number;
  /** Active ledgers identified; distinct from discoveredTasks (total candidates). */
  activeTasks: number;
  closedTasks: number;
  foreignTasks: number;
  unreadTasks: number;
  discoveredRecommendations: number;
  outputBytes: number;
  outputLines: number;
  /** Fail-closed minimal reports serialize compactly to guarantee the hard budget. */
  outputCompact: boolean;
  memoryBodyBytesRead: number;
  memoryBodyByteLimit: number;
  taskLedgerBytesRead: number;
  taskLedgerByteLimit: number;
  statusRawBytes: number;
  statusRawByteLimit: number;
  statusRawTruncated: boolean;
  workspaceChangedFiles: number;
  workspaceFileLimit: number;
  workspaceBytesHashed: number;
  workspaceByteLimit: number;
  budgetExhausted: string[];
}

interface BootstrapReportBase {
  version: 3;
  detail: BootstrapDetail;
  /** Installed skill entry; the discovery layer for agents that arrived without the always-on entry. */
  skill: string;
  /** Present when the startup command received the user's raw request. */
  route: BootstrapRouteSummary | null;
  projectSummary: BootstrapProjectSummary;
  taskState: 'ok' | 'skipped' | 'inconclusive';
  taskSummaries: BootstrapTaskSummary[];
  /** Minimal Memory summary; recommendations live only in `memoryRecommendations`. */
  memory: { state: BootstrapState; root: string };
  scan: BootstrapScan;
  omitted: { sections: string[]; activeTasks: number; recommendations: number };
  truncated: boolean;
  reasons: string[];
}

export interface BootstrapBriefReport extends BootstrapReportBase {
  detail: 'brief';
  memoryRecommendations: BootstrapMemoryRecommendationProjection[];
}

export interface BootstrapFullReport extends BootstrapReportBase {
  detail: 'full';
  memoryRecommendations: BootstrapRecommendation[];
  memory: BootstrapReportBase['memory'] & {
    metadata: BootstrapMetadata[];
    core: BootstrapMemoryRead['core'];
    maintenance: BootstrapMemoryRead['maintenance'];
  };
}

export type BootstrapReport = BootstrapBriefReport | BootstrapFullReport;

export interface BootstrapOptions {
  detail?: BootstrapDetail;
  json?: boolean;
  /** The user's current request, verbatim; routes documentation inside the same command. */
  query?: string[];
  intent?: DocumentationIntent;
  /** Prior-turn intent to inherit for an explicit same-thread continuation request. */
  continueFrom?: DocumentationIntent;
  /**
   * Explicit automatic-injection context. Restricted Memory documents only
   * surface when at least one declared relevance dimension intersects; an
   * absent context injects unrestricted documents only.
   */
  relevance?: RelevanceContext;
}

const briefOmittedSections = [
  'project.status',
  'task.evidence',
  'memory.metadata',
  'memory.core',
  'memory.maintenance',
];

export function measure(json: string): { bytes: number; lines: number } {
  return { bytes: Buffer.byteLength(json, 'utf8'), lines: json.split('\n').length };
}

/**
 * The single serialization owner for bootstrap output. Normal reports are
 * pretty-printed; a fail-closed minimal report (`scan.outputCompact`) serializes
 * compactly so the guaranteed-minimal skeleton always fits the hard budget.
 * Every measurement and the final emitted JSON use this exact function.
 */
export function serializeBootstrapReport(report: BootstrapReport): string {
  return JSON.stringify(report, null, report.scan.outputCompact ? undefined : 2);
}

function projectSummaryOf(result: ProjectSnapshotBudgetResult): BootstrapProjectSummary {
  const { snapshot } = result;
  return {
    root: snapshot.root,
    branch: snapshot.branch,
    head: snapshot.head,
    dirty: snapshot.dirty,
    workspaceDigest: snapshot.workspaceDigest,
    statusCount: snapshot.status.length,
  };
}

export interface BootstrapAssembleInput {
  detail: BootstrapDetail;
  skill: string;
  route: BootstrapRouteSummary | null;
  snapshotResult: ProjectSnapshotBudgetResult;
  memory: BootstrapMemoryRead;
  tasks: BootstrapTaskRead;
  recommendations: BootstrapRecommendation[];
  discoveredRecommendations: number;
  reasons: string[];
  budgetExhausted: string[];
  ledgerLimit: number;
  recommendationLimit: number;
}

/** Build the full draft report; the output fitter and finalize step bound it afterwards. */
export function assembleBootstrapReport(input: BootstrapAssembleInput): BootstrapReport {
  const { detail, snapshotResult, memory, tasks, recommendations } = input;
  const snapshot = snapshotResult.snapshot;
  const memoryRecommendations =
    detail === 'brief'
      ? recommendations.map(({ reference, reasonCodes, requiresReverification }) => ({
          reference,
          reasonCodes,
          requiresReverification,
        }))
      : recommendations;
  return {
    version: 3 as const,
    detail,
    skill: input.skill,
    route: input.route,
    projectSummary: projectSummaryOf(snapshotResult),
    taskState: tasks.state,
    taskSummaries: tasks.summaries,
    memory: {
      state: memory.state,
      root: snapshot.memory.root,
      ...(detail === 'full'
        ? { metadata: memory.metadata, core: memory.core, maintenance: memory.maintenance }
        : {}),
    },
    memoryRecommendations,
    scan: {
      maxMetadata: bootstrapMemoryCandidateRowLimit,
      maxTasks: input.ledgerLimit,
      maxRecommendations: input.recommendationLimit,
      maxOutputBytes:
        detail === 'brief' ? bootstrapBriefOutputByteLimit : bootstrapFullOutputByteLimit,
      maxOutputLines:
        detail === 'brief' ? bootstrapBriefOutputLineLimit : bootstrapFullOutputLineLimit,
      discoveredMetadata: memory.discoveredMetadata,
      discoveredTasks: tasks.discovered,
      activeTasks: tasks.active,
      closedTasks: tasks.closed,
      foreignTasks: tasks.foreign,
      unreadTasks: tasks.unread,
      discoveredRecommendations: input.discoveredRecommendations,
      outputBytes: 0,
      outputLines: 0,
      outputCompact: false,
      memoryBodyBytesRead: memory.bodyBytesRead,
      memoryBodyByteLimit: bootstrapMemoryBodyByteLimit,
      taskLedgerBytesRead: tasks.ledgerBytesRead,
      taskLedgerByteLimit: bootstrapTaskLedgerByteLimit,
      statusRawBytes: snapshotResult.statusRawBytes,
      statusRawByteLimit,
      statusRawTruncated: snapshotResult.statusRawTruncated,
      workspaceChangedFiles: snapshotResult.workspace.changedFiles,
      workspaceFileLimit: snapshotResult.workspace.fileLimit,
      workspaceBytesHashed: snapshotResult.workspace.bytesHashed,
      workspaceByteLimit: snapshotResult.workspace.byteLimit,
      budgetExhausted: input.budgetExhausted,
    },
    omitted: {
      sections: detail === 'brief' ? briefOmittedSections : [],
      // Only active ledgers beyond the summary cap are omitted; discovered
      // totals (closed/foreign/unread) never inflate this count.
      activeTasks: tasks.omittedActive,
      recommendations: Math.max(0, input.discoveredRecommendations - recommendations.length),
    },
    truncated: false,
    reasons: input.reasons,
  } as BootstrapReport;
}
