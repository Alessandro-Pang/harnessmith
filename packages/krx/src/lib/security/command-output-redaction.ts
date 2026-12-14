import { containsHighConfidenceSecret } from '@kyrbis/shared/security/high-confidence-secret';
import type { Io } from '../../types.js';

export const redactedCommandDiagnostic =
  'Command output redacted because it contains high-confidence secret material';

/** Machine-readable redaction notice: `--json` consumers must still be able to parse. */
function redactedCommandReport(): string {
  return JSON.stringify({
    version: 1,
    ok: false,
    error: { code: 'OUTPUT_REDACTED', message: redactedCommandDiagnostic, exitCode: 3 },
  });
}

/**
 * Wrap the command IO so a secret-bearing value never reaches stdout/stderr. The
 * notice stays machine-readable in `--json` mode and `onRedact` lets the caller
 * turn a withheld output into a non-zero exit instead of a silent success.
 */
export function redactingCommandIo(io: Io, json: boolean, onRedact: () => void): Io {
  const emit = (operation: Io['log'], values: unknown[]) => {
    const containsSecret = values.some((value) =>
      containsHighConfidenceSecret(typeof value === 'string' ? value : String(value ?? '')),
    );
    if (!containsSecret) {
      operation.call(io, ...values);
      return;
    }
    onRedact();
    operation.call(io, json ? redactedCommandReport() : redactedCommandDiagnostic);
  };
  return {
    log: (message: unknown = '', ...optional: unknown[]) => emit(io.log, [message, ...optional]),
    error: (message: unknown = '', ...optional: unknown[]) =>
      emit(io.error, [message, ...optional]),
  };
}
