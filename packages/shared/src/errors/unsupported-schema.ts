/**
 * Host-neutral fail-closed contract for unsupported artifact versions
 * (final optimization plan §3.1, WP1 T01-03). Every install record, Memory
 * root/record, Task ledger, Backup bundle, Sync base/journal, Handoff transfer
 * and profile artifact that does not match the current schema rejects with this
 * exact payload. There is no migration, conversion, dual-read, dual-write or
 * silent repair; the old artifact stays untouched.
 *
 * This is a leaf primitive shared by the installer and the embedded runtime. It
 * must not depend on either calling package.
 */
export interface UnsupportedSchemaPayload {
  artifact: string;
  foundVersion: unknown;
  expectedVersion: number;
  reasonCode: 'unsupported-schema';
  nextAction: string;
}

export const unsupportedSchemaNextAction =
  'Keep the old data untouched; recreate it with the current schema writers outside this runtime.';

export class UnsupportedSchemaError extends Error {
  readonly reasonCode = 'unsupported-schema' as const;

  constructor(
    readonly artifact: string,
    readonly foundVersion: unknown,
    readonly expectedVersion: number,
    readonly nextAction: string = unsupportedSchemaNextAction,
  ) {
    super(
      `Unsupported schema for ${artifact}: found ${String(foundVersion)}, expected ${expectedVersion}`,
    );
    this.name = 'UnsupportedSchemaError';
  }

  payload(): UnsupportedSchemaPayload {
    return {
      artifact: this.artifact,
      foundVersion: this.foundVersion,
      expectedVersion: this.expectedVersion,
      reasonCode: this.reasonCode,
      nextAction: this.nextAction,
    };
  }
}

/** Type guard usable across package boundaries without importing the class. */
export function isUnsupportedSchemaError(error: unknown): error is UnsupportedSchemaError {
  return error instanceof UnsupportedSchemaError;
}
