import { CliUsageError, parseMemoryScope } from '../../lib/memory/project/memory-scope.js';
import { storageCheck } from '../../lib/memory/storage/check/storage-check.js';
import {
  recoverStorageOperation,
  type StorageRecoveryOutcome,
} from '../../lib/memory/storage/recovery/storage-recover.js';
import { initializeStorageRoot } from '../../lib/memory/storage/storage-layout.js';
import {
  initializeProjectStorage,
  resolveStorageScope,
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
  scope?: string,
  io: Io = console,
  {
    json = false,
    global: globalFlag,
    project,
  }: { json?: boolean; global?: boolean; project?: string } = {},
): StorageInitResult {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret([scope], 'Memory storage init request');
  const parsed = parseMemoryScope(
    scope,
    {
      ...(globalFlag === undefined ? {} : { global: globalFlag }),
      ...(project === undefined ? {} : { project }),
    },
    'krx memory storage-init',
  );
  if (parsed.kind === 'shared') {
    throw new CliUsageError(
      'krx memory storage-init: shared is a global read filter, not an install target; use krx memory storage-init --global',
    );
  }
  let result: StorageInitResult;
  if (parsed.kind === 'global') {
    const initialized = initializeStorageRoot(runtime.memoryHome);
    result = { version: 2, action: initialized.action, root: initialized.root, scope: 'global' };
  } else {
    const initialized = initializeProjectStorage(runtime, parsed.path);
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
export interface MemoryRecoverReport extends StorageRecoveryOutcome {
  /** Whether this specific recorded operation was recovered. */
  operationRecovered: boolean;
  /** Root-level post-check validity; independent of the single operation. */
  rootValid: boolean;
  postCheck: {
    valid: boolean;
    storageState: string;
    issues: string[];
    nextAction: string | null;
  };
}

export function memoryRecover(
  runtime: Runtime,
  scope: string | undefined,
  operationId: string,
  io: Io = console,
  {
    json = false,
    global: globalFlag,
    project,
  }: { json?: boolean; global?: boolean; project?: string } = {},
): MemoryRecoverReport {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret([scope, operationId], 'Memory recover request');
  const scopeOptions = {
    ...(globalFlag === undefined ? {} : { global: globalFlag }),
    ...(project === undefined ? {} : { project }),
  };
  const resolved = resolveStorageScope(runtime, scope, scopeOptions);
  const outcome = withStorageTransaction(
    runtime,
    scope,
    ({ root, db, now }) => recoverStorageOperation(root, db, operationId, now),
    { scopeOptions },
  );
  // Root-level post-check: recovering one operation does not make the whole root
  // healthy. A missing body elsewhere keeps rootValid:false and is never faked
  // as recovered.
  const post = storageCheck(resolved.root, scope ?? '.');
  const report: MemoryRecoverReport = {
    ...outcome,
    operationRecovered: outcome.status === 'recovered',
    rootValid: post.valid,
    postCheck: {
      valid: post.valid,
      storageState: post.storageState,
      issues: post.issues,
      nextAction: post.nextAction,
    },
  };
  if (json) io.log(JSON.stringify(report, null, 2));
  else
    io.log(
      `${outcome.status} ${outcome.operationId}: ${outcome.reasonCode} ` +
        `(operationRecovered=${report.operationRecovered}, rootValid=${report.rootValid})`,
    );
  if (outcome.status === 'blocked') {
    throw new Error(
      `Memory recovery blocked: ${outcome.reasonCode} (${operationId}); rootValid=${report.rootValid}`,
    );
  }
  return report;
}
