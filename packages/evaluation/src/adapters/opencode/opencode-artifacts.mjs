/**
 * Thin OpenCode artifact redaction helper. Collects the provider-secret values
 * actually forwarded through `OPENCODE_EVAL_PROVIDER_ENV` (overrides first, then
 * ambient — the same resolution the child environment uses), replaces every
 * literal occurrence via split/join, and only then delegates to the shared
 * sanitizer/budget. Bare secrets without a known token prefix never reach
 * persisted evidence (host captures, normalized evidence, process errors).
 */
import { sanitizeAndBoundArtifact } from '../../scenarios/support/artifacts.mjs';
import { providerEnvironmentNames } from './opencode-environment.ts';

/**
 * Exact secret values the transport would forward for this environment.
 * @param {NodeJS.ProcessEnv} [overrides]
 * @param {NodeJS.ProcessEnv} [ambient]
 * @returns {string[]}
 */
export function forwardedProviderSecrets(overrides = {}, ambient = process.env) {
  const names = providerEnvironmentNames(
    overrides.OPENCODE_EVAL_PROVIDER_ENV ?? ambient.OPENCODE_EVAL_PROVIDER_ENV,
  );
  /** @type {Set<string>} */
  const values = new Set();
  for (const name of names) {
    const value = overrides[name] ?? ambient[name];
    if (typeof value === 'string' && value.length > 0) values.add(value);
  }
  return [...values];
}

/**
 * Replace every literal occurrence of each forwarded secret value.
 * @param {string} text
 * @param {readonly string[]} secrets
 */
export function redactForwardedSecrets(text, secrets) {
  let redacted = String(text);
  for (const secret of secrets) {
    if (!secret) continue;
    // Evidence contains both raw text and repeatedly JSON-encoded captures. Redact
    // the value at every encoding layer so quotes, backslashes, and control
    // characters cannot survive as an escapable credential in persisted JSON.
    /** @type {Set<string>} */
    const forms = new Set();
    let encoded = secret;
    for (let depth = 0; depth < 6; depth += 1) {
      forms.add(encoded);
      encoded = JSON.stringify(encoded).slice(1, -1);
    }
    for (const form of [...forms].sort((a, b) => b.length - a.length)) {
      redacted = redacted.split(form).join('[REDACTED PROVIDER SECRET]');
    }
  }
  return redacted;
}

/**
 * Redact forwarded provider secrets, then sanitize and byte-bound one artifact.
 * @param {unknown} input
 * @param {number} maxBytes
 * @param {NodeJS.ProcessEnv} [overrides]
 * @param {NodeJS.ProcessEnv} [ambient]
 */
export function sanitizeAndBoundOpenCodeArtifact(
  input,
  maxBytes,
  overrides = {},
  ambient = process.env,
) {
  const secrets = forwardedProviderSecrets(overrides, ambient);
  return sanitizeAndBoundArtifact(redactForwardedSecrets(String(input), secrets), maxBytes);
}
