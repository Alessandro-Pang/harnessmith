import { errorMessage } from '@kyrbis/shared/errors/error-message';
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

/** @public Machine-readable CLI error report used by launchers and JSON consumers. */
export interface MachineErrorReport {
  version: 1;
  ok: false;
  error: {
    code: KyrbisErrorCode;
    message: string;
    exitCode: number;
  };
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
  const failure =
    error instanceof KyrbisError
      ? error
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
  };
}
