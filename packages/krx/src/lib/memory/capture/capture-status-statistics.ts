import type { CaptureEvent } from './capture-events.js';

export interface EventStatistics {
  discoveryRuns: number;
  candidatesDiscovered: number;
  candidatesProposed: number;
  candidatesWritten: number;
  candidatesSkipped: number;
  candidatesFailed: number;
  candidatesUnchanged: number;
  skipReasons: Record<string, number>;
  failureReasons: Record<string, number>;
}

export function eventStatistics(events: readonly CaptureEvent[]): EventStatistics {
  const stats: EventStatistics = {
    discoveryRuns: 0,
    candidatesDiscovered: 0,
    candidatesProposed: 0,
    candidatesWritten: 0,
    candidatesSkipped: 0,
    candidatesFailed: 0,
    candidatesUnchanged: 0,
    skipReasons: {},
    failureReasons: {},
  };
  const runIds = new Set<string>();
  for (const event of events) {
    runIds.add(event.runId);
    switch (event.outcome) {
      case 'discovered':
        stats.candidatesDiscovered += 1;
        break;
      case 'proposed':
        stats.candidatesProposed += 1;
        break;
      case 'written':
        stats.candidatesWritten += 1;
        break;
      case 'skipped':
        stats.candidatesSkipped += 1;
        stats.skipReasons[event.reasonCode] = (stats.skipReasons[event.reasonCode] ?? 0) + 1;
        break;
      case 'failed':
        stats.candidatesFailed += 1;
        stats.failureReasons[event.reasonCode] = (stats.failureReasons[event.reasonCode] ?? 0) + 1;
        break;
      case 'unchanged':
        stats.candidatesUnchanged += 1;
        break;
    }
  }
  stats.discoveryRuns = runIds.size;
  return stats;
}

/**
 * Isolate the device event window to one scope. A bound project matches the
 * projectId the capture ran under; global/shared match the candidate namespace.
 * Legacy events without projectId/namespace never match a specific scope, so
 * they only surface in the device aggregate. An unbound/conflict project has no
 * identity to isolate by and falls back to the device window.
 */
export function scopeEvents(
  events: readonly CaptureEvent[],
  scope: { kind: 'global' | 'shared' | 'project'; projectId: string | null; resolution: string },
): readonly CaptureEvent[] {
  if (scope.kind === 'project') {
    if (scope.resolution !== 'bound' || !scope.projectId) return events;
    const projectId = scope.projectId;
    return events.filter((event) => event.projectId === projectId);
  }
  const namespace = scope.kind === 'shared' ? 'shared' : 'global';
  return events.filter((event) => event.namespace === namespace);
}
