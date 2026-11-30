import {
  recoverStorageOperation,
  type StorageRecoveryOutcome,
} from '../../lib/memory/storage/recovery/storage-recover.js';
import { initializeStorageRoot } from '../../lib/memory/storage/storage-layout.js';
import {
  initializeProjectStorage,
  withStorageTransaction,
} from '../../lib/memory/storage/storage-transaction.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Io, Runtime } from '../../types.js';

export interface StorageInitResult {
  version: 2;
  action: 'initialized' | 'unchanged';
  root: string;
  scope: 'global' | 'project';
  projectId?: string;
}

/** Clean-install schema 2 layout; occupied or legacy roots fail closed. */
export function memoryStorageInit(
  runtime: Runtime,
  scope = '.',
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): StorageInitResult {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret([scope], 'Memory storage init request');
  let result: StorageInitResult;
  if (scope === 'global') {
    const initialized = initializeStorageRoot(runtime.memoryHome);
    result = { version: 2, action: initialized.action, root: initialized.root, scope: 'global' };
  } else {
    const initialized = initializeProjectStorage(runtime, scope);
    result = {
      version: 2,
      action: initialized.action,
      root: initialized.root,
      scope: 'project',
      projectId: initialized.projectId,
    };
  }
  if (json) io.log(JSON.stringify(result, null, 2));
  else io.log(`${result.action} memory storage: ${result.root}`);
  return result;
}

/** Explicit recovery of one recorded storage operation; never auto-repairs. */
export function memoryRecover(
  runtime: Runtime,
  scope: string,
  operationId: string,
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): StorageRecoveryOutcome {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret([scope, operationId], 'Memory recover request');
  const outcome = withStorageTransaction(runtime, scope, ({ root, db, now }) =>
    recoverStorageOperation(root, db, operationId, now),
  );
  if (json) io.log(JSON.stringify(outcome, null, 2));
  else io.log(`${outcome.status} ${outcome.operationId}: ${outcome.reasonCode}`);
  if (outcome.status === 'blocked') {
    throw new Error(`Memory recovery blocked: ${outcome.reasonCode} (${operationId})`);
  }
  return outcome;
}
