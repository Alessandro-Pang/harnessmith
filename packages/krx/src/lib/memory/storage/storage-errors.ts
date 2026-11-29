/**
 * Storage-specific fail-closed failures for the schema 2 Memory store. The
 * cross-package unsupported-version contract lives in
 * `@kyrbis/shared/errors/unsupported-schema`; payloads never carry raw bodies,
 * secrets or "auto-repaired" claims.
 */
export type StorageFailureCode =
  | 'layout-occupied'
  | 'storage-inconsistent'
  | 'recovery-required'
  | 'committed-but-check-failed'
  | 'committed-cleanup-required'
  | 'durability-degraded'
  | 'capture-diagnostics-unavailable';

export class StorageFailureError extends Error {
  constructor(
    readonly code: StorageFailureCode,
    message: string,
    readonly operationId?: string,
  ) {
    super(message);
    this.name = 'StorageFailureError';
  }
}
