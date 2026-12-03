import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import memoryCaptureEventSchema from '../../../../../../template/skills/krx-harness/assets/schemas/memory-capture-event.schema.json' with {
  type: 'json',
};
import { withExclusiveDirectoryLock } from '../../filesystem/locking/exclusive-lock.js';
import { compileJsonSchema } from '../../schema/assert-json-schema.js';
import { canonicalJsonString } from '../storage/canonical-json.js';

const captureEventValidator = compileJsonSchema(memoryCaptureEventSchema);

/**
 * Device-level bounded sanitized capture event stream (WP2 T02-11). This JSONL
 * file is the audit fact source; SQLite `capture_events` is only a rebuildable
 * projection. Entries never carry raw prompts, bodies or tool arguments, and
 * they never enter Git sync. The stream survives uninitialized roots, occupied
 * layouts, corrupt DBs and pending recovery.
 */
const captureEventOutcomes = [
  'discovered',
  'written',
  'proposed',
  'skipped',
  'failed',
  'unchanged',
] as const;
export type CaptureEventOutcome = (typeof captureEventOutcomes)[number];

export interface CaptureEvent {
  schemaVersion: 2;
  eventId: string;
  runId: string;
  at: string;
  namespace?: string;
  /** Bound project identity the capture ran under; absent for global/legacy events. */
  projectId?: string;
  candidateKind?: string;
  candidateDigest?: string;
  outcome: CaptureEventOutcome;
  reasonCode: string;
  memoryId?: string;
}

export const captureEventLimits = {
  maxEntries: 2_000,
  maxBytes: 512 * 1024,
  maxAgeMs: 30 * 24 * 60 * 60 * 1000,
} as const;

function captureDiagnosticsRoot(stateRoot: string): string {
  return join(stateRoot, 'memory-capture');
}

export function captureEventsPath(stateRoot: string): string {
  return join(captureDiagnosticsRoot(stateRoot), 'events.jsonl');
}

function windowMetaPath(stateRoot: string): string {
  return join(captureDiagnosticsRoot(stateRoot), 'window.json');
}

export function newCaptureRunId(): string {
  return `run_${randomUUID().replaceAll('-', '')}`;
}

export function newCaptureEventId(): string {
  return `evt_${randomUUID().replaceAll('-', '')}`;
}

function isCaptureEvent(value: unknown): value is CaptureEvent {
  return captureEventValidator(value);
}

function parseEvents(content: string): CaptureEvent[] {
  const events: CaptureEvent[] = [];
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isCaptureEvent(parsed)) events.push(parsed);
    } catch {
      // A torn tail line is dropped; the stream stays bounded and queryable.
    }
  }
  return events;
}

function readExistingEvents(stateRoot: string): CaptureEvent[] {
  const path = captureEventsPath(stateRoot);
  if (!existsSync(path)) return [];
  const entry = lstatSync(path);
  if (entry.isSymbolicLink() || !entry.isFile()) return [];
  // Read at most twice the retention budget; oversized files are trimmed from
  // the head instead of failing the diagnostics path.
  const maxRead = captureEventLimits.maxBytes * 2;
  const size = statSync(path).size;
  const content = readFileSync(path, 'utf8');
  const events = parseEvents(size > maxRead ? content.slice(content.length - maxRead) : content);
  return events;
}

function readTrimmedCount(stateRoot: string): number {
  const path = windowMetaPath(stateRoot);
  if (!existsSync(path)) return 0;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { trimmed?: unknown };
    return typeof parsed.trimmed === 'number' && parsed.trimmed >= 0 ? parsed.trimmed : 0;
  } catch {
    return 0;
  }
}

export interface CaptureAppendResult {
  persisted: boolean;
  reasonCode?: 'capture-diagnostics-unavailable';
}

/** Append sanitized events under the device lock; trim by count and age. */
export function appendCaptureEvents(
  stateRoot: string,
  events: readonly CaptureEvent[],
  now = Date.now(),
): CaptureAppendResult {
  if (events.length === 0) return { persisted: true };
  const root = captureDiagnosticsRoot(stateRoot);
  try {
    return withExclusiveDirectoryLock(
      root,
      'Memory capture diagnostics',
      () => {
        assertSafePath(root, captureEventsPath(stateRoot));
        const cutoff = now - captureEventLimits.maxAgeMs;
        const parsedExisting = readExistingEvents(stateRoot);
        const existing = parsedExisting.filter((event) => Date.parse(event.at) >= cutoff);
        const ageDropped = parsedExisting.length - existing.length;
        const combined = [...existing, ...events];
        const dropped = Math.max(0, combined.length - captureEventLimits.maxEntries);
        const retained = combined.slice(dropped);
        let content = retained.map((event) => canonicalJsonString(event)).join('\n');
        content = content.length > 0 ? `${content}\n` : '';
        while (Buffer.byteLength(content) > captureEventLimits.maxBytes && retained.length > 0) {
          retained.shift();
          content = retained.map((event) => canonicalJsonString(event)).join('\n');
          content = content.length > 0 ? `${content}\n` : '';
        }
        atomicWrite(captureEventsPath(stateRoot), content, 0o600);
        const trimmed =
          readTrimmedCount(stateRoot) + ageDropped + (combined.length - retained.length);
        atomicWrite(
          windowMetaPath(stateRoot),
          `${JSON.stringify({ schemaVersion: 2, trimmed, updatedAt: new Date(now).toISOString() })}\n`,
          0o600,
        );
        return { persisted: true };
      },
      { directoryMode: 0o700 },
    );
  } catch {
    return { persisted: false, reasonCode: 'capture-diagnostics-unavailable' };
  }
}

export interface CaptureEventWindow {
  available: boolean;
  entries: CaptureEvent[];
  since: string | null;
  truncated: boolean;
  reasonCode?: 'capture-diagnostics-unavailable';
}

/** Read the retained window; never reads Memory bodies or the DB. */
export function readCaptureEventWindow(stateRoot: string, now = Date.now()): CaptureEventWindow {
  try {
    const diagnosticsRoot = captureDiagnosticsRoot(stateRoot);
    for (const path of [stateRoot, diagnosticsRoot]) {
      if (existsSync(path) && !lstatSync(path).isDirectory()) {
        return {
          available: false,
          entries: [],
          since: null,
          truncated: false,
          reasonCode: 'capture-diagnostics-unavailable',
        };
      }
    }
    const path = captureEventsPath(stateRoot);
    if (!existsSync(path)) {
      return { available: true, entries: [], since: null, truncated: false };
    }
    const cutoff = now - captureEventLimits.maxAgeMs;
    const parsed = readExistingEvents(stateRoot);
    const entries = parsed.filter((event) => Date.parse(event.at) >= cutoff);
    return {
      available: true,
      entries,
      since: entries[0]?.at ?? null,
      // Age-dropped entries are truncation too: the window must not present
      // itself as the complete history when retention removed lines.
      truncated: readTrimmedCount(stateRoot) > 0 || parsed.length > entries.length,
    };
  } catch {
    return {
      available: false,
      entries: [],
      since: null,
      truncated: false,
      reasonCode: 'capture-diagnostics-unavailable',
    };
  }
}
