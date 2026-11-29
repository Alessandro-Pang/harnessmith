import type { SqliteConnection } from '../../lib/memory/storage/driver/contracts.js';
import type { MemoryNamespace } from '../../lib/memory/storage/memory-identity.js';
import { StorageFailureError } from '../../lib/memory/storage/storage-errors.js';
import { detectStorageLayout } from '../../lib/memory/storage/storage-layout.js';
import { readDocumentRow } from '../../lib/memory/storage/storage-rows.js';
import {
  resolveStorageScope,
  type StorageScope,
  withStorageRead,
  withStorageTransaction,
} from '../../lib/memory/storage/storage-transaction.js';
import {
  reanchorDocumentSources,
  type VerificationOutcome,
  verifyDocumentSources,
} from '../../lib/memory/verification/source-reverify.js';
import {
  assessDocumentVerification,
  type VerificationAssessment,
  type VerificationIdentity,
  type VerificationInput,
} from '../../lib/memory/verification/source-verification.js';
import type { SourceVerificationRecord } from '../../lib/memory/verification/verification-record.js';
import {
  type CorroborationAttestation,
  corroborateDocumentSources,
} from '../../lib/memory/verification/verification-state.js';
import { readVerificationRecord } from '../../lib/memory/verification/verification-store.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Io, Runtime } from '../../types.js';

/**
 * Public Source verification commands (WP4 CLI wiring, design §3.4). Read-only
 * assessment (`verify --dry-run`) never persists; `verify`, `reanchor` and
 * `corroborate` write device-local records under the Memory root lock. Drift
 * only invalidates `fresh` and emits a review candidate — it never auto-judges a
 * document wrong, deletes it or rewrites it.
 */
export interface MemoryVerificationReport {
  version: 1;
  mode: 'assess' | 'verify' | 'reanchor' | 'corroborate';
  root: string;
  memoryId: string;
  namespace: MemoryNamespace;
  state: VerificationAssessment['state'];
  reasonCode: string;
  drift: boolean;
  candidate: VerificationOutcome['candidate'];
  record: SourceVerificationRecord | null;
  independentSources?: number;
}

function identityOf(scope: StorageScope): VerificationIdentity {
  return {
    projectId: scope.context.projectId,
    workspaceId: scope.context.workspaceId,
  };
}

function verificationInput(
  runtime: Runtime,
  scope: StorageScope,
  root: string,
  db: SqliteConnection,
  memoryId: string,
): VerificationInput {
  return {
    stateRoot: runtime.stateRoot,
    root,
    db,
    memoryId,
    namespace: scope.namespace,
    identity: identityOf(scope),
    projectRoot: scope.context.projectRoot,
    record: readVerificationRecord(runtime.stateRoot, scope.namespace, memoryId),
  };
}

function assertManagedScope(runtime: Runtime, scopeInput: string): StorageScope {
  const scope = resolveStorageScope(runtime, scopeInput);
  const layout = detectStorageLayout(scope.root);
  if (layout !== 'managed') {
    throw new StorageFailureError(
      layout === 'legacy' ? 'storage-inconsistent' : 'layout-occupied',
      `Memory root is not a managed schema 2 layout: ${scope.root}`,
    );
  }
  return scope;
}

function reportOf(
  mode: MemoryVerificationReport['mode'],
  scope: StorageScope,
  memoryId: string,
  outcome: VerificationOutcome,
): MemoryVerificationReport {
  // For a write command the result is the established record; the assessment
  // only describes what was observed. When no valid record could be established
  // (unreadable content / unobservable sources) the assessment state stands.
  return {
    version: 1,
    mode,
    root: scope.root,
    memoryId,
    namespace: scope.namespace,
    state: outcome.record?.state ?? outcome.assessment.state,
    reasonCode: outcome.record?.reasonCode ?? outcome.assessment.reasonCode,
    drift: outcome.assessment.drift,
    candidate: outcome.candidate,
    record: outcome.record,
  };
}

function emit(report: MemoryVerificationReport, io: Io, json: boolean): MemoryVerificationReport {
  if (json) io.log(JSON.stringify(report, null, 2));
  else {
    io.log(`${report.mode} ${report.memoryId}: ${report.state} (${report.reasonCode})`);
    if (report.candidate) {
      io.log(
        `  review candidate: ${report.candidate.reasonCode} [${report.candidate.evidence.join(', ')}]`,
      );
    }
    if (report.independentSources !== undefined) {
      io.log(`  independent sources: ${report.independentSources}`);
    }
  }
  return report;
}

/** Read-only assessment; never writes a record or touches the document. */
export function memoryAssess(
  runtime: Runtime,
  scopeInput: string,
  memoryId: string,
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): MemoryVerificationReport {
  assertNoHighConfidenceSecret([scopeInput, memoryId], 'Memory assess request');
  const scope = assertManagedScope(runtime, scopeInput);
  const report = withStorageRead(runtime, scopeInput, (db) => {
    if (!readDocumentRow(db, memoryId)) throw new Error(`Unknown memory document: ${memoryId}`);
    const assessment = assessDocumentVerification(
      verificationInput(runtime, scope, scope.root, db, memoryId),
    );
    return {
      version: 1 as const,
      mode: 'assess' as const,
      root: scope.root,
      memoryId,
      namespace: scope.namespace,
      state: assessment.state,
      reasonCode: assessment.reasonCode,
      drift: assessment.drift,
      candidate: null,
      record: readVerificationRecord(runtime.stateRoot, scope.namespace, memoryId),
    };
  });
  return emit(report, io, json);
}

/** Explicit verification check; establishes/refreshes fresh or invalidates drift. */
export function memoryVerify(
  runtime: Runtime,
  scopeInput: string,
  memoryId: string,
  io: Io = console,
  { json = false, dryRun = false }: { json?: boolean; dryRun?: boolean } = {},
): MemoryVerificationReport {
  assertNoHighConfidenceSecret([scopeInput, memoryId], 'Memory verify request');
  if (dryRun) return memoryAssess(runtime, scopeInput, memoryId, io, { json });
  const scope = assertManagedScope(runtime, scopeInput);
  const outcome = withStorageTransaction(runtime, scopeInput, ({ root, db, now }) =>
    verifyDocumentSources(verificationInput(runtime, scope, root, db, memoryId), now),
  );
  return emit(reportOf('verify', scope, memoryId, outcome), io, json);
}

/** Manual re-verification after review; re-anchors to current content/sources. */
export function memoryReanchor(
  runtime: Runtime,
  scopeInput: string,
  memoryId: string,
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): MemoryVerificationReport {
  assertNoHighConfidenceSecret([scopeInput, memoryId], 'Memory reanchor request');
  const scope = assertManagedScope(runtime, scopeInput);
  const outcome = withStorageTransaction(runtime, scopeInput, ({ root, db, now }) =>
    reanchorDocumentSources(verificationInput(runtime, scope, root, db, memoryId), now),
  );
  return emit(reportOf('reanchor', scope, memoryId, outcome), io, json);
}

/** Accumulate independent corroborating sources on an existing record. */
export function memoryCorroborate(
  runtime: Runtime,
  scopeInput: string,
  memoryId: string,
  attestation: CorroborationAttestation,
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): MemoryVerificationReport {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret(
    [scopeInput, memoryId, attestation.source, attestation.session],
    'Memory corroborate request',
  );
  const scope = assertManagedScope(runtime, scopeInput);
  withStorageRead(runtime, scopeInput, (db) => {
    if (!readDocumentRow(db, memoryId)) throw new Error(`Unknown memory document: ${memoryId}`);
  });
  const { record, independentSources } = corroborateDocumentSources(
    runtime.stateRoot,
    scope.namespace,
    memoryId,
    attestation,
  );
  const report: MemoryVerificationReport = {
    version: 1,
    mode: 'corroborate',
    root: scope.root,
    memoryId,
    namespace: scope.namespace,
    state: record.state,
    reasonCode: record.reasonCode ?? 'verified',
    drift: false,
    candidate: null,
    record,
    independentSources,
  };
  return emit(report, io, json);
}
