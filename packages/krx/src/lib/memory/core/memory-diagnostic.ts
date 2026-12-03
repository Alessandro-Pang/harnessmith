import { containsHighConfidenceSecret } from '@kyrbis/shared/security/high-confidence-secret';
import type { Io } from '../../../types.js';
import { sanitizeDiagnosticText } from './memory-root-path-rules.js';

export type MemoryDiagnosticCode =
  | 'non-canonical-reference'
  | 'input-identity'
  | 'handoff-identity';

export function reportMemoryDiagnostic(io: Io, code: MemoryDiagnosticCode, message: string): void {
  io.error(message, { memoryDiagnosticCode: code });
}

export function memoryDiagnosticCode(value: unknown): MemoryDiagnosticCode | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const code = (value as { memoryDiagnosticCode?: unknown }).memoryDiagnosticCode;
  return ['non-canonical-reference', 'input-identity', 'handoff-identity'].includes(String(code))
    ? (code as MemoryDiagnosticCode)
    : undefined;
}

const redactedSecretDiagnostic =
  'Memory validation diagnostic redacted because it contains high-confidence secret material';

/** Io wrapper that redacts high-confidence secrets and sanitizes diagnostics. */
export function redactingIo(io: Io): Io {
  const safeMessage = (message: unknown) => {
    const text = String(message);
    return containsHighConfidenceSecret(text)
      ? redactedSecretDiagnostic
      : sanitizeDiagnosticText(text);
  };
  return {
    log: (message: unknown = '') => io.log(safeMessage(message)),
    error: (message: unknown = '', ...optional: unknown[]) =>
      io.error(safeMessage(message), ...optional),
  };
}
