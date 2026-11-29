/**
 * The frozen driver decision (T00-08) accepts the built-in `node:sqlite` on
 * Node >= 22.20 after deterministic verification. Node still prints an
 * ExperimentalWarning on first import; the Runtime CLI contract requires clean
 * machine-readable stderr, so this module filters exactly that one warning.
 * It must be evaluated before `node:sqlite` is imported. No other warning is
 * suppressed.
 */
const originalEmitWarning = process.emitWarning.bind(process);

process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const message = typeof warning === 'string' ? warning : warning.message;
  const type =
    typeof warning === 'object' && warning.name
      ? warning.name
      : typeof rest[0] === 'string'
        ? rest[0]
        : '';
  if (type === 'ExperimentalWarning' && message.includes('SQLite')) return;
  return (originalEmitWarning as (...args: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

export {};
