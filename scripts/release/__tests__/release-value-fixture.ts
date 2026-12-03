import { readFileSync } from 'node:fs';
import {
  candidateArtifact,
  digest,
} from '../../../packages/evaluation/src/__tests__/run-fixture.js';
import { writeValueEvidenceCore, writeValueReportCore } from './release-value-fixture-core.js';

const releaseValueHead = 'a'.repeat(40);

/**
 * Build a complete frozen measured four-arm runs directory (raw trials + transcripts + check
 * evidence) and its summary report, bound to one exact candidate artifact and HEAD. The summary is
 * derived from the same raw records the strict release loader recomputes, so a faithful fixture
 * passes while any tampering with the raw evidence is rejected.
 */
export function writeValueReport(
  directory: string,
  overrides: Record<string, unknown> = {},
  candidateSha256: string = digest(readFileSync(candidateArtifact)),
  head: string = releaseValueHead,
): string {
  return writeValueReportCore(directory, overrides, candidateSha256, head, candidateArtifact);
}

/** Persist the value report plus its release binding so finalization/resume can re-prove it. */
export function writeValueEvidence(directory: string, candidateSha256: string, head: string): void {
  writeValueEvidenceCore(directory, candidateSha256, head, candidateArtifact);
}
