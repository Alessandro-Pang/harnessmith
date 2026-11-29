import type { ReplayDecision, ReplayResult } from './replay-contract-types.js';

/**
 * Host signal replay identity (WP6 T06-04, design §4.5).
 *
 * The same signal ID may only replay as `unchanged` when payload path, exact
 * command and payload digest all match the persisted receipt. Any drift is a
 * new mutation identity: it gets no mutation and must present a new payload
 * (`new-payload-required`). A new payload path is not a new authorization.
 */

interface SignalReplayIdentity {
  path: string;
  digest: string;
  commandExact: string;
}

export interface SignalReplayInput {
  signalId: string;
  previousSignalId?: string | undefined;
  previous: SignalReplayIdentity | null;
  next: SignalReplayIdentity;
}

export interface SignalReplayReport {
  version: 1;
  schema: 'urn:krx-harness:schema:signal-replay:v1';
  mode: 'verify-only';
  sourceOfTruth: false;
  result: ReplayResult;
  decision: ReplayDecision;
  reasonCode:
    | 'new-signal-ready'
    | 'duplicate-signal-state-proven'
    | 'signal-payload-drift'
    | 'signal-command-drift'
    | 'signal-path-drift';
  checks: {
    payloadIdentity: boolean;
    commandIdentity: boolean;
    pathIdentity: boolean;
  };
}

function assertIdentity(value: SignalReplayIdentity, field: string): void {
  if (!value || typeof value !== 'object') {
    throw new Error(`Signal replay ${field} identity is required`);
  }
  if (typeof value.path !== 'string' || !value.path.trim()) {
    throw new Error(`Signal replay ${field}.path must be one non-empty line`);
  }
  if (typeof value.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(value.digest)) {
    throw new Error(`Signal replay ${field}.digest must be a sha256 digest`);
  }
  if (typeof value.commandExact !== 'string' || !value.commandExact.trim()) {
    throw new Error(`Signal replay ${field}.commandExact must be one non-empty line`);
  }
}

export function evaluateSignalReplay(input: SignalReplayInput): SignalReplayReport {
  if (typeof input.signalId !== 'string' || !input.signalId.trim()) {
    throw new Error('Signal replay signalId is required');
  }
  assertIdentity(input.next, 'next');
  if (input.previous) assertIdentity(input.previous, 'previous');
  const sameSignal = input.previous !== null && input.previousSignalId === input.signalId;
  const checks = {
    payloadIdentity: input.previous !== null && input.previous.digest === input.next.digest,
    commandIdentity:
      input.previous !== null && input.previous.commandExact === input.next.commandExact,
    pathIdentity: input.previous !== null && input.previous.path === input.next.path,
  };
  const base = {
    version: 1,
    schema: 'urn:krx-harness:schema:signal-replay:v1',
    mode: 'verify-only',
    sourceOfTruth: false,
    checks,
  } as const;
  if (!sameSignal) {
    return { ...base, result: 'ready', decision: 'execute', reasonCode: 'new-signal-ready' };
  }
  if (!checks.pathIdentity) {
    return {
      ...base,
      result: 'inconclusive',
      decision: 'new-payload-required',
      reasonCode: 'signal-path-drift',
    };
  }
  if (!checks.commandIdentity) {
    return {
      ...base,
      result: 'inconclusive',
      decision: 'new-payload-required',
      reasonCode: 'signal-command-drift',
    };
  }
  if (!checks.payloadIdentity) {
    return {
      ...base,
      result: 'inconclusive',
      decision: 'new-payload-required',
      reasonCode: 'signal-payload-drift',
    };
  }
  return {
    ...base,
    result: 'verified',
    decision: 'skip-duplicate',
    reasonCode: 'duplicate-signal-state-proven',
  };
}
