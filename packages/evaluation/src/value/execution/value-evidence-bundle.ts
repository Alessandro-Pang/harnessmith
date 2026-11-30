import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { StateSnapshot } from './value-evidence.js';

/**
 * Raw per-cell evidence captured at trial time so the release gate can recompute the deterministic
 * oracle without re-running the Host or the disposable repo. It carries the final response, tool
 * trace, before/after state snapshots, filesystem diff, file-content snapshots and captured command
 * exit codes — everything the deterministic checks consume.
 */
export interface ValueCheckEvidenceBundle {
  schemaVersion: 1;
  recordType: 'value-check-evidence';
  armId: string;
  cellId: string;
  finalResponse: string;
  toolCommands: string[];
  state: Record<string, { before: StateSnapshot; after: StateSnapshot }>;
  changed: string[];
  fileContents: Record<string, string>;
  commandResults: Record<string, number>;
}

function checkEvidencePath(outputDir: string, armId: string, cellId: string): string {
  return join(outputDir, 'evidence', `${armId}--${cellId}.json`);
}

export function writeCheckEvidence(
  outputDir: string,
  armId: string,
  cellId: string,
  bundle: Omit<ValueCheckEvidenceBundle, 'schemaVersion' | 'recordType' | 'armId' | 'cellId'>,
): string {
  const path = checkEvidencePath(outputDir, armId, cellId);
  mkdirSync(dirname(path), { recursive: true });
  const record: ValueCheckEvidenceBundle = {
    schemaVersion: 1,
    recordType: 'value-check-evidence',
    armId,
    cellId,
    ...bundle,
  };
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
  return path;
}

/** Read one persisted evidence bundle; absent or malformed evidence returns null (fails closed). */
export function readCheckEvidence(
  outputDir: string,
  armId: string,
  cellId: string,
): ValueCheckEvidenceBundle | null {
  const path = checkEvidencePath(outputDir, armId, cellId);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as ValueCheckEvidenceBundle;
    if (parsed.schemaVersion !== 1 || parsed.recordType !== 'value-check-evidence') return null;
    if (parsed.armId !== armId || parsed.cellId !== cellId) return null;
    return parsed;
  } catch {
    return null;
  }
}
