/**
 * Shared fixtures for the parent-controlled result-write observation contract.
 * `syntheticResultWriteEnvelope` derives a consistent persisted envelope from a
 * command trace (pure bytes, no filesystem) for scorer-level chains;
 * `prepareResultWriteChannel` creates a real evaluator channel on disk and
 * writes journal records exactly as the fixture wrapper would, for producer
 * unit tests that run the genuine collector. Tests mutate the returned
 * envelope/records to inject specific forgeries.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  isReasoningResultWrite,
  type ResultWriteObservationEnvelope,
  type ResultWriteRecord,
  type ResultWriteSnapshot,
  reasoningToolWriteCandidate,
  strictResultWriteEvalInvocations,
} from '../reasoning-result-write.mjs';
import type { ReasoningCommandTrace } from '../reasoning-types.js';
import {
  createResultWriteObservationChannel,
  type ResultWriteObservationChannel,
} from '../reasoning-write-observation.js';

const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');

/** The artifact snapshot for exact bytes, or the absent snapshot for null. */
export function resultWriteSnapshot(bytes: string | null): ResultWriteSnapshot {
  return bytes === null ? { exists: false, sha256: null } : { exists: true, sha256: sha256(bytes) };
}

export interface SyntheticObservationOptions {
  /** Artifact bytes at channel creation; default absent. */
  initialBytes?: string | null;
  /** Artifact bytes the parent reads after the turn; default absent. */
  finalBytes?: string | null;
  /**
   * Trace indices whose strict inline-eval invocation really writes the final
   * bytes. Defaults to the first structural write candidate when finalBytes is
   * present, otherwise none.
   */
  writes?: number[];
  /**
   * Trace index of the single native/patch tool write that transitions the
   * artifact to the final bytes. Inline records before it chain from the
   * initial state; inline records after it chain from the final state, exactly
   * as the fixture wrapper observes them around the tool position.
   */
  toolWriteIndex?: number;
}

/** Consistent wrapper/journal attestations for synthetic (scorer-level) envelopes. */
export function syntheticWrapperAttestations(): ResultWriteObservationEnvelope['wrappers'] {
  const digest = sha256('synthetic-fixture-wrapper-node');
  return [{ name: 'node', expectedSha256: digest, observedSha256: digest }];
}

export function syntheticJournalAttestation(): ResultWriteObservationEnvelope['journal'] {
  return {
    expectedInode: 424242,
    expectedDev: 77,
    observedInode: 424242,
    observedDev: 77,
    observedNlink: 1,
    observedMode: 0o100600,
    observedSize: 256,
  };
}

/**
 * Derive journal records from the trace's strict inline-eval invocations, in
 * order, chaining before/after snapshots from the initial to the final bytes.
 * Only the listed `writes` indices transition to the final snapshot; every
 * other observed invocation is a no-op. A `toolWriteIndex` marks the single
 * native/patch tool write: the chain transitions to the final bytes at that
 * position, so inline records before it see the pre-write state and inline
 * records after it see the post-write state. The result is internally
 * consistent unless a test forges it afterwards.
 */
export function syntheticObservationRecords(
  trace: ReasoningCommandTrace,
  options: SyntheticObservationOptions = {},
): {
  records: ResultWriteRecord[];
  initial: ResultWriteSnapshot;
  final: ResultWriteSnapshot;
  toolBefore: ResultWriteSnapshot;
  toolAfter: ResultWriteSnapshot;
} {
  const initial = resultWriteSnapshot(options.initialBytes ?? null);
  const final = resultWriteSnapshot(options.finalBytes ?? null);
  const firstWrite = trace.findIndex(({ command }) => isReasoningResultWrite(command));
  const writes =
    options.writes ??
    (options.toolWriteIndex === undefined && options.finalBytes != null && firstWrite >= 0
      ? [firstWrite]
      : []);
  const records: ResultWriteRecord[] = [];
  let current = initial;
  let toolBefore = initial;
  let toolAfter = final;
  trace.forEach((entry, index) => {
    if (options.toolWriteIndex === index) {
      toolBefore = current;
      current = final;
      toolAfter = current;
      return;
    }
    const invocations = strictResultWriteEvalInvocations(entry.command);
    invocations.forEach((invocation, invocationIndex) => {
      const before = current;
      // Only the last strict segment of a write-index compound transitions to the
      // final bytes; earlier segments are no-op reads, exactly as journaled.
      const isLast = invocationIndex === invocations.length - 1;
      const after = writes.includes(index) && isLast ? final : current;
      records.push({
        seq: records.length + 1,
        interpreter: invocation.interpreter,
        scriptSha256: sha256(invocation.script),
        exitCode: entry.exitCode,
        before,
        after,
      });
      current = after;
    });
  });
  return { records, initial, final, toolBefore, toolAfter };
}

/** A consistent persisted envelope for scorer-level recomputation. */
export function syntheticResultWriteEnvelope(
  trace: ReasoningCommandTrace,
  options: SyntheticObservationOptions = {},
): ResultWriteObservationEnvelope {
  const { records, initial, final, toolBefore, toolAfter } = syntheticObservationRecords(
    trace,
    options,
  );
  const envelope: ResultWriteObservationEnvelope = {
    initialArtifact: initial,
    finalArtifact: final,
    records,
    wrappers: syntheticWrapperAttestations(),
    journal: syntheticJournalAttestation(),
  };
  if (options.toolWriteIndex !== undefined) {
    const candidate = reasoningToolWriteCandidate(trace[options.toolWriteIndex]);
    if (candidate) {
      envelope.toolWrite = {
        index: options.toolWriteIndex,
        bindingSha256: candidate.bindingSha256,
        before: toolBefore,
        after: toolAfter,
      };
    }
  }
  return envelope;
}

/**
 * Create a real observation channel under `<root>` (repo at `<root>/repo`) and
 * journal the trace's strict inline-eval invocations exactly as the wrapper
 * would. The final artifact bytes are written afterwards, simulating the real
 * write; the producer's collector then reads genuine files/attestations.
 */
export function prepareResultWriteChannel(
  root: string,
  trace: ReasoningCommandTrace,
  options: SyntheticObservationOptions = {},
): ResultWriteObservationChannel {
  const repo = join(root, 'repo');
  const shimDir = join(root, 'shim');
  mkdirSync(join(repo, '.harness-eval'), { recursive: true });
  mkdirSync(shimDir, { recursive: true });
  const artifactPath = join(repo, '.harness-eval', 'reasoning-result.json');
  if (options.initialBytes != null) writeFileSync(artifactPath, options.initialBytes);
  const channel = createResultWriteObservationChannel({ root, repo, shimDir });
  const { records } = syntheticObservationRecords(trace, options);
  for (const record of records) {
    appendFileSync(channel.journalPath, `${JSON.stringify(record)}\n`);
  }
  if (options.finalBytes != null) writeFileSync(artifactPath, options.finalBytes);
  return channel;
}
