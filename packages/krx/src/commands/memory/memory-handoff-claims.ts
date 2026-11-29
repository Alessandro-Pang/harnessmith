import {
  acceptHandoff,
  ackHandoff,
  type HandoffAcceptResult,
  type HandoffClaimMutation,
  type HandoffOfferReport,
  offerHandoffs,
  releaseHandoff,
} from '../../lib/memory/handoff/handoff-claims.js';
import {
  captureHandoffStorage,
  type HandoffStorageOptions,
  type HandoffStorageResult,
} from '../../lib/memory/handoff/handoff-store.js';
import {
  resolveStorageScope,
  withStorageRead,
  withStorageTransaction,
} from '../../lib/memory/storage/storage-transaction.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import { boundCentralTaskRoot } from '../../lib/task/task-root.js';
import { readTask } from '../../lib/task/task-store.js';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Io, Runtime } from '../../types.js';

/**
 * WP6 claim commands: offer/accept/ack/release plus the typed schema 2
 * capture writer. Re-exported through memory-autopilot.ts to keep the
 * existing import surface stable.
 */

export interface OfferHandoffCommandOptions {
  session?: string;
  json?: boolean;
}

export interface AcceptHandoffCommandOptions {
  session: string;
  generation: number;
  owner: string;
  claimId?: string;
  json?: boolean;
}

export interface AckHandoffCommandOptions {
  session: string;
  generation: number;
  owner: string;
  claimId?: string;
  json?: boolean;
}

export interface ReleaseHandoffCommandOptions {
  session: string;
  generation: number;
  owner?: string;
  reset?: boolean;
  json?: boolean;
}

/** Non-consuming offer: identity/source/age/relevance only, never the body. */
export function offerHandoffCommand(
  runtime: Runtime,
  scope: string,
  options: OfferHandoffCommandOptions,
  io: Io = console,
): HandoffOfferReport {
  assertNoHighConfidenceSecret([scope, options.session ?? ''], 'Memory handoff offer request');
  const report = withStorageRead(runtime, scope, (db, storageScope) =>
    offerHandoffs(db, storageScope.namespace, new Date().toISOString(), {
      ...(options.session === undefined ? {} : { session: options.session }),
    }),
  );
  if (options.json) io.log(JSON.stringify(report, null, 2));
  else io.log(`${report.offers.length} handoff offer(s); read-only, nothing consumed`);
  return report;
}

/** Atomic accept inside the workstream lock; body only for the owning session. */
export function acceptHandoffCommand(
  runtime: Runtime,
  scope: string,
  options: AcceptHandoffCommandOptions,
  io: Io = console,
): HandoffAcceptResult {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret(
    [scope, options.session, options.owner, options.claimId ?? ''],
    'Memory handoff accept request',
  );
  const result = withStorageTransaction(runtime, scope, ({ root, db, scope: storageScope, now }) =>
    acceptHandoff(
      root,
      db,
      storageScope.namespace,
      {
        session: options.session,
        generation: options.generation,
        owner: options.owner,
        ...(options.claimId === undefined ? {} : { claimId: options.claimId }),
      },
      now,
    ),
  );
  if (options.json) io.log(JSON.stringify(result, null, 2));
  else io.log(`${result.action} claim ${result.claim.claimId} (${result.claim.state})`);
  return result;
}

/** ack after the recovery context confirmed delivery; owner re-checked in-transaction. */
export function ackHandoffCommand(
  runtime: Runtime,
  scope: string,
  options: AckHandoffCommandOptions,
  io: Io = console,
): HandoffClaimMutation {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret(
    [scope, options.session, options.owner, options.claimId ?? ''],
    'Memory handoff ack request',
  );
  const result = withStorageTransaction(runtime, scope, ({ db, now }) =>
    ackHandoff(
      db,
      {
        session: options.session,
        generation: options.generation,
        owner: options.owner,
        ...(options.claimId === undefined ? {} : { claimId: options.claimId }),
      },
      now,
    ),
  );
  if (options.json) io.log(JSON.stringify(result, null, 2));
  else io.log(`${result.action} claim ${result.claim.claimId} (${result.claim.state})`);
  return result;
}

/** Manual release/reset: the only takeover path; no automatic lease exists. */
export function releaseHandoffCommand(
  runtime: Runtime,
  scope: string,
  options: ReleaseHandoffCommandOptions,
  io: Io = console,
): HandoffClaimMutation {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret(
    [scope, options.session, options.owner ?? ''],
    'Memory handoff release request',
  );
  const result = withStorageTransaction(runtime, scope, ({ db, now }) =>
    releaseHandoff(
      db,
      {
        session: options.session,
        generation: options.generation,
        ...(options.owner === undefined ? {} : { owner: options.owner }),
        ...(options.reset === undefined ? {} : { reset: options.reset }),
      },
      now,
    ),
  );
  if (options.json) io.log(JSON.stringify(result, null, 2));
  else io.log(`${result.action} claim ${result.claim.claimId} (${result.claim.state})`);
  return result;
}

export type { HandoffStorageOptions, HandoffStorageResult };

/** Typed schema 2 handoff capture: the claimable snapshot writer. */
export function captureHandoffStorageCommand(
  runtime: Runtime,
  scope: string,
  options: HandoffStorageOptions,
  io: Io = console,
): HandoffStorageResult {
  // The Task store is a separate owner; the command composes a read-only binding
  // reader so the Memory handoff writer never imports Task I/O. Scope resolution
  // is deferred until a task binding is actually required, so request-field
  // secret/shape checks in the writer run first.
  const readTaskBinding = (taskId: string) => {
    const storageScope = resolveStorageScope(runtime, scope);
    // Task bindings require the bound central Task store; global personal
    // Memory and unbound/conflict contexts never read a fallback root.
    const taskRoot = boundCentralTaskRoot(runtime, storageScope.context);
    const task = readTask(storageScope.context.projectRoot ?? scope, taskId, taskRoot).value;
    return { status: task.status, nextAction: task.nextAction };
  };
  return captureHandoffStorage(runtime, scope, options, io, { readTaskBinding });
}
