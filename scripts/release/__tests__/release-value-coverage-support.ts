import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeValueReportCore } from './release-value-fixture-core.js';

/** Shared constants/helpers for the native c8 release value evidence drivers. */
export const valueCandidateSha256 = 'a'.repeat(64);
export const valueHead = 'a'.repeat(40);
export const valueCandidatePath = '/kyrbis-value-candidate.tgz';

export function valueTempDirectory(): string {
  return mkdtempSync(join(tmpdir(), 'kyrbis-c8-value-evidence-'));
}

export function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

export function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function trialPath(directory: string, armId: string, cellId: string): string {
  return join(directory, 'trials', armId, `${cellId}.json`);
}

export function bundlePath(directory: string, armId: string, cellId: string): string {
  return join(directory, 'evidence', `${armId}--${cellId}.json`);
}

export function faithfulValueReport(
  directory: string,
  overrides: Record<string, unknown> = {},
): string {
  return writeValueReportCore(
    directory,
    overrides,
    valueCandidateSha256,
    valueHead,
    valueCandidatePath,
  );
}
