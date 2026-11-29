import { resolve } from 'node:path';
import type { Runtime } from '../../types.js';
import { offerHandoffs, readHandoffClaimRecord } from '../memory/handoff/handoff-claims.js';
import { resolveProjectMemoryContext } from '../memory/project/project-memory-context.js';
import { detectStorageLayout } from '../memory/storage/storage-layout.js';
import { withStorageRead } from '../memory/storage/storage-transaction.js';
import { boundCentralTaskRoot } from '../task/task-root.js';
import { readTask } from '../task/task-store.js';
import type { HostSignalCheckpoint, HostSignalReceipt } from './host-signal-contract.js';

/**
 * Deterministic checkpoint freeze: the recovery point a new context can use
 * without any model call. Task/Handoff reads degrade honestly when unreadable;
 * the receipt already carries the pointers and workspace identity.
 */
export function freezeCheckpoint(
  runtime: Runtime,
  scopeInput: string,
  receipt: HostSignalReceipt,
  receiptPath: string,
  now: string,
): HostSignalCheckpoint {
  const context = resolveProjectMemoryContext(runtime, scopeInput);
  let task: HostSignalCheckpoint['task'] = null;
  if (receipt.pointers.task) {
    const id = receipt.pointers.task.id;
    try {
      // Unbound/global/conflict contexts have no central Task store; the
      // checkpoint degrades to unavailable instead of reading a checkout root.
      const taskRoot = boundCentralTaskRoot(runtime, context);
      const record = readTask(context.projectRoot ?? resolve(scopeInput), id, taskRoot);
      task = {
        id,
        available: true,
        status: record.value.status,
        nextAction: record.value.nextAction,
      };
    } catch (error) {
      task = {
        id,
        available: false,
        reason: String(error instanceof Error ? error.message : error),
      };
    }
  }
  let handoff: HostSignalCheckpoint['handoff'] = null;
  let activeHandoffs: HostSignalCheckpoint['activeHandoffs'] = [];
  // Handoff storage is only readable for the global personal root or a bound
  // central project; an unbound/conflict checkout `.agent-docs` is never opened.
  const storageReadable =
    context.rootKind === 'global-personal' ||
    (context.resolution === 'bound' && Boolean(context.projectId));
  try {
    if (storageReadable && detectStorageLayout(context.memoryRoot) === 'managed') {
      withStorageRead(runtime, scopeInput, (db, scope) => {
        if (receipt.pointers.handoff) {
          const claim = readHandoffClaimRecord(
            db,
            receipt.pointers.handoff.sessionBase,
            receipt.pointers.handoff.handoffGeneration,
          );
          handoff = {
            sessionBase: receipt.pointers.handoff.sessionBase,
            handoffGeneration: receipt.pointers.handoff.handoffGeneration,
            claimState: claim ? claim.state : null,
            memoryId: claim ? claim.memoryId : null,
          };
        }
        activeHandoffs = offerHandoffs(db, scope.namespace, now).offers.map((offer) => ({
          memoryId: offer.memoryId,
          sessionBase: offer.sessionBase,
          handoffGeneration: offer.handoffGeneration,
        }));
      });
    }
  } catch {
    // Unreadable storage never fabricates recovery content; the frozen
    // checkpoint keeps the deterministic receipt identity only.
  }
  return {
    schemaVersion: 1,
    signalId: receipt.signalId,
    frozenAt: now,
    receiptPath,
    workspace: receipt.workspace,
    task,
    handoff,
    activeHandoffs,
  };
}
