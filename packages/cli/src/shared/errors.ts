import { errorMessage } from '@kyrbis/shared/errors/error-message';
import {
  isUnsupportedSchemaError,
  type UnsupportedSchemaPayload,
} from '@kyrbis/shared/errors/unsupported-schema';
import { SafePathError } from '@kyrbis/shared/filesystem/path';

/** @public Stable code emitted by the CLI error contract. */
export type KyrbisErrorCode =
  | 'CLI_USAGE'
  | 'SAFETY_CONFLICT'
  | 'UNSAFE_PATH'
  | 'OPERATION_LOCKED'
  | 'INTEGRITY_ERROR'
  | 'STATE_CONFLICT'
  | 'INTERNAL_ERROR';

type KyrbisErrorOptions = ErrorOptions & { reason?: string };

export class KyrbisError extends Error {
  readonly code: KyrbisErrorCode;
  readonly exitCode: number;
  readonly reason?: string | undefined;

  constructor(
    code: KyrbisErrorCode,
    message: string,
    exitCode: number,
    options: KyrbisErrorOptions = {},
  ) {
    const { reason, ...errorOptions } = options;
    super(message, errorOptions);
    this.name = 'KyrbisError';
    this.code = code;
    this.exitCode = exitCode;
    this.reason = reason;
  }
}

/**
 * Self-contained mirror of the shared unsupported-schema payload for the public CLI report. The
 * packed declarations must not reference the private shared workspace, so the five contract fields
 * are declared here structurally instead of importing the shared type into the public surface.
 * @public
 */
export interface MachineUnsupportedSchema {
  artifact: string;
  foundVersion: unknown;
  expectedVersion: number;
  reasonCode: 'unsupported-schema';
  nextAction: string;
}

/** @public Machine-readable CLI error report used by launchers and JSON consumers. */
export interface MachineErrorReport {
  version: 1;
  ok: false;
  error: {
    code: KyrbisErrorCode;
    message: string;
    exitCode: number;
  };
  /**
   * Full fail-closed payload for an unsupported artifact schema. Present whenever the failure is
   * an UnsupportedSchemaError so launchers keep all five contract fields instead of a wrapped message.
   */
  unsupportedSchema?: MachineUnsupportedSchema;
}

/**
 * Recover the unified unsupported-schema payload even across bundle boundaries. The runtime
 * bundle and the CLI error module each inline the shared error class, so `instanceof` alone is
 * not reliable when a krx-thrown error reaches the kyrbis/krx bin reporter; fall back to the
 * stable error name and the five contract fields.
 */
function unsupportedSchemaPayload(error: unknown): UnsupportedSchemaPayload | null {
  if (isUnsupportedSchemaError(error)) return error.payload();
  if (!(error instanceof Error) || error.name !== 'UnsupportedSchemaError') return null;
  const candidate = error as Error & {
    artifact?: unknown;
    foundVersion?: unknown;
    expectedVersion?: unknown;
    reasonCode?: unknown;
    nextAction?: unknown;
    payload?: () => UnsupportedSchemaPayload;
  };
  if (typeof candidate.payload === 'function') return candidate.payload();
  if (
    typeof candidate.artifact === 'string' &&
    candidate.reasonCode === 'unsupported-schema' &&
    typeof candidate.expectedVersion === 'number' &&
    typeof candidate.nextAction === 'string'
  ) {
    return {
      artifact: candidate.artifact,
      foundVersion: candidate.foundVersion,
      expectedVersion: candidate.expectedVersion,
      reasonCode: 'unsupported-schema',
      nextAction: candidate.nextAction,
    };
  }
  return null;
}

function isSafePathError(error: unknown): error is SafePathError {
  if (error instanceof SafePathError) return true;
  if (!(error instanceof Error) || error.name !== 'SafePathError') return false;
  const candidate = error as Error & { kind?: unknown; path?: unknown };
  return (
    ['escape', 'symlink', 'resolves-outside'].includes(String(candidate.kind)) &&
    typeof candidate.path === 'string'
  );
}

/**
 * Duck-typed recognition of the Runtime's CLI usage error across the bundle
 * boundary (the Runtime cannot import the outer KyrbisError class). Mirrors the
 * SafePathError precedent so a usage failure keeps its CLI_USAGE classification
 * and its precise alternative-command message.
 */
function isCliUsageError(error: unknown): error is Error {
  return (
    error instanceof Error &&
    error.name === 'CliUsageError' &&
    (error as Error & { code?: unknown }).code === 'CLI_USAGE'
  );
}

function unsafePathError(error: SafePathError): KyrbisError {
  const message =
    error.kind === 'escape'
      ? `Unsafe path escapes its authorized root: ${error.path}`
      : error.kind === 'symlink'
        ? `Unsafe path contains a symbolic link: ${error.path}`
        : `Unsafe path resolves outside its authorized root: ${error.path}`;
  return new KyrbisError('UNSAFE_PATH', message, 3, { cause: error });
}

export function machineErrorReport(error: unknown): MachineErrorReport {
  const commanderCode =
    error instanceof Error && 'code' in error
      ? String((error as Error & { code?: string }).code)
      : '';
  const schemaPayload = unsupportedSchemaPayload(error);
  const failure =
    error instanceof KyrbisError
      ? error
      : schemaPayload
        ? new KyrbisError('INTEGRITY_ERROR', errorMessage(error), 3, {
            cause: error instanceof Error ? error : undefined,
          })
        : isSafePathError(error)
          ? unsafePathError(error)
          : isCliUsageError(error)
            ? new KyrbisError('CLI_USAGE', errorMessage(error), 2, { cause: error })
            : commanderCode.startsWith('commander.')
              ? new KyrbisError('CLI_USAGE', errorMessage(error), 2, {
                  cause: error instanceof Error ? error : undefined,
                })
              : new KyrbisError('INTERNAL_ERROR', errorMessage(error), 1, {
                  cause: error instanceof Error ? error : undefined,
                });
  return {
    version: 1,
    ok: false,
    error: {
      code: failure.code,
      message: failure.message,
      exitCode: failure.exitCode,
    },
    ...(schemaPayload ? { unsupportedSchema: schemaPayload } : {}),
  };
}
