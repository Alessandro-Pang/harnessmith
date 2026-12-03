/**
 * Independent per-Host reasoning trace verification for the case scorer. The
 * persisted structural booleans are never trusted: each is recomputed from the
 * persisted commandTrace AND the persisted parent-observation envelope with the
 * strict Host parser the matching observer uses, and any disagreement fails
 * closed. A synchronously recomputed evidenceDigest cannot rescue a forged
 * trace, and guest-printed observation footers in command output are inert:
 * only the envelope's journal records, digest chain, and attestations count.
 */
import { recomputeCodexReasoningEvidence } from '../../adapters/codex/reasoning/reasoning-recompute.js';
import { recomputeOpenCodeReasoningEvidence } from '../../adapters/opencode/reasoning/reasoning-recompute.js';
import {
  isResultWriteObservationEnvelope,
  type ResultWriteObservationEnvelope,
} from '../../reasoning/reasoning-result-write.mjs';
import { getReasoningScenario } from '../../reasoning/reasoning-scenarios.js';
import type {
  ReasoningCommandTrace,
  ReasoningNativeAction,
} from '../../reasoning/reasoning-types.js';
import { verifyReasoningDimensionsAndIsolation } from './eval-reasoning-dimensions.js';

type JsonRecord = Record<string, unknown>;

const structuralKeys = [
  'routeJson',
  'modeHit',
  'activationMatched',
  'reasoningSectionRead',
  'routeRawQueryMatched',
  'routeCommandSucceeded',
  'sectionReadBeforeResult',
] as const;

export type RecomputedEvidence = { [key in (typeof structuralKeys)[number]]: boolean } & {
  bootstrapCommandSucceeded?: boolean;
  bootstrapBeforeRoute?: boolean;
  reasoningModeCount: number;
  resultWriteProven: boolean;
  resultWriteUncertain: boolean;
};

function persistedNativeAction(value: unknown, index: number): ReasoningNativeAction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`reasoning commandTrace entry ${index} native action must be an object`);
  }
  const native = value as JsonRecord;
  if (
    typeof native.tool !== 'string' ||
    typeof native.target !== 'string' ||
    !(native.path === undefined || typeof native.path === 'string') ||
    !(
      native.outcome === 'completed' ||
      native.outcome === 'failed' ||
      native.outcome === 'pending'
    ) ||
    !(native.offset === undefined || Number.isInteger(native.offset)) ||
    !(native.limit === undefined || Number.isInteger(native.limit))
  ) {
    throw new Error(`reasoning commandTrace entry ${index} native action is malformed`);
  }
  return {
    tool: native.tool,
    target: native.target,
    ...(native.path === undefined ? {} : { path: native.path }),
    outcome: native.outcome,
    ...(native.offset === undefined ? {} : { offset: native.offset as number }),
    ...(native.limit === undefined ? {} : { limit: native.limit as number }),
  };
}

function persistedCommandTrace(value: unknown): ReasoningCommandTrace {
  if (!Array.isArray(value)) throw new Error('reasoning commandTrace must be an array');
  return value.map((item: unknown, index: number) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`reasoning commandTrace entry ${index} must be an object`);
    }
    const entry = item as JsonRecord;
    if (
      typeof entry.command !== 'string' ||
      typeof entry.output !== 'string' ||
      !(entry.exitCode === null || typeof entry.exitCode === 'number')
    ) {
      throw new Error(`reasoning commandTrace entry ${index} is malformed`);
    }
    return {
      command: entry.command,
      exitCode: entry.exitCode as number | null,
      output: entry.output,
      ...(typeof entry.cwd === 'string' ? { cwd: entry.cwd } : {}),
      ...(entry.native === undefined ? {} : { native: persistedNativeAction(entry.native, index) }),
    };
  });
}

/**
 * The persisted parent-observation envelope. It is mandatory except in the
 * shared evaluator-failure shape; null is the honest "no trusted channel"
 * value and can never prove a write. Malformed envelopes fail closed.
 */
function persistedResultWriteObservation(
  value: unknown,
  outcome: unknown,
): ResultWriteObservationEnvelope | null | undefined {
  if (value === undefined) {
    if (outcome !== 'evaluator-failed') {
      throw new Error('reasoning evidence resultWriteObservation is missing');
    }
    return undefined;
  }
  if (value === null) return null;
  if (!isResultWriteObservationEnvelope(value)) {
    throw new Error('reasoning evidence resultWriteObservation is malformed');
  }
  return value as ResultWriteObservationEnvelope;
}

/**
 * Recompute route/rawQuery/mode/activation, bootstrap, bootstrap-before-route
 * ordering, section, and write ordering from the persisted trace and observation
 * envelope and compare every persisted field. Both Codex and OpenCode must
 * declare both bootstrap fields except in the shared evaluator-failure shape,
 * which omits host-specific evidence.
 */
export function verifyReasoningTraceEvidence(
  record: JsonRecord,
  evidence: JsonRecord,
  scenarioId: string,
): void {
  const host = record.host;
  if (!host || typeof host !== 'object' || Array.isArray(host)) {
    throw new Error('reasoning record host must be an object');
  }
  const adapter = (host as JsonRecord).adapter;
  const scenario = getReasoningScenario(scenarioId);
  const trace = persistedCommandTrace(evidence.commandTrace);
  const observation = persistedResultWriteObservation(
    evidence.resultWriteObservation,
    record.outcome,
  );
  const recomputed: RecomputedEvidence | undefined =
    adapter === 'codex'
      ? recomputeCodexReasoningEvidence(trace, scenario, observation)
      : adapter === 'opencode'
        ? recomputeOpenCodeReasoningEvidence(trace, scenario, observation)
        : undefined;
  if (!recomputed) throw new Error('reasoning record host adapter is not supported');
  for (const key of structuralKeys) {
    if (evidence[key] !== recomputed[key]) {
      throw new Error(`reasoning evidence ${key} does not match the persisted commandTrace`);
    }
  }
  if (evidence.bootstrapCommandSucceeded === undefined) {
    if (record.outcome !== 'evaluator-failed') {
      throw new Error('reasoning evidence bootstrapCommandSucceeded is missing');
    }
    return;
  }
  if (evidence.bootstrapCommandSucceeded !== recomputed.bootstrapCommandSucceeded) {
    throw new Error(
      'reasoning evidence bootstrapCommandSucceeded does not match the persisted commandTrace',
    );
  }
  if (evidence.bootstrapBeforeRoute === undefined) {
    if (record.outcome !== 'evaluator-failed') {
      throw new Error('reasoning evidence bootstrapBeforeRoute is missing');
    }
    return;
  }
  if (evidence.bootstrapBeforeRoute !== recomputed.bootstrapBeforeRoute) {
    throw new Error(
      'reasoning evidence bootstrapBeforeRoute does not match the persisted commandTrace',
    );
  }
  // Unknown-mutation uncertainty is recomputed, never trusted; absent means false.
  if ((evidence.resultWriteUncertain === true) !== (recomputed.resultWriteUncertain === true)) {
    throw new Error(
      'reasoning evidence resultWriteUncertain does not match the persisted commandTrace',
    );
  }
  verifyReasoningDimensionsAndIsolation(evidence, scenario, trace, recomputed, adapter);
}
