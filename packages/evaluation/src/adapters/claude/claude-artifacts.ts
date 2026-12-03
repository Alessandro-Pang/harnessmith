import { createHash } from 'node:crypto';

/** Redact high-confidence secret material before any host capture is persisted. */
function sanitizedText(input: unknown): string {
  return String(input)
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/gu,
      '[REDACTED PRIVATE KEY]',
    )
    .replace(
      /-----BEGIN (?:(?:(?:RSA|DSA|EC|OPENSSH|ENCRYPTED) )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/gu,
      '[REDACTED PRIVATE KEY HEADER]',
    )
    .replace(/(authorization\s*:\s*bearer\s+)[^\s"']+/giu, '$1[REDACTED]')
    .replace(
      /("(?:access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|password|secret|cookie)"\s*:\s*")[^"]*(")/giu,
      '$1[REDACTED]$2',
    )
    .replace(/\b(password|token|secret|cookie|api[_-]?key)=([^\s&]+)/giu, '$1=[REDACTED]')
    .replace(
      /\b(?:AKIA[0-9A-Z]{16}|github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{36}|glpat-[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{35}|sk_live_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{20,}|sk-[A-Za-z0-9_-]{8,})\b/gu,
      '[REDACTED TOKEN]',
    );
}

function prefixWithinBytes(value: string, budget: number): string {
  if (budget <= 0) return '';
  let low = 0;
  let high = value.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(value.slice(0, middle)) <= budget) low = middle;
    else high = middle - 1;
  }
  return value.slice(0, low);
}

function suffixWithinBytes(value: string, budget: number): string {
  if (budget <= 0) return '';
  let low = 0;
  let high = value.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(value.slice(value.length - middle)) <= budget) low = middle;
    else high = middle - 1;
  }
  return value.slice(value.length - low);
}

/**
 * Exact secret values forwarded into a Claude child environment (the explicit
 * `ANTHROPIC_API_KEY` auth passthrough). Values are never persisted to evidence;
 * every capture/evidence sink redacts them before bytes are saved.
 */
export function forwardedClaudeSecrets(env: NodeJS.ProcessEnv): string[] {
  const value = env.ANTHROPIC_API_KEY;
  return typeof value === 'string' && value.length > 0 ? [value] : [];
}

/**
 * Replace every literal occurrence of each forwarded secret value at every JSON
 * encoding layer (same contract as the OpenCode provider-secret redaction), so
 * quotes/backslashes cannot survive as an escapable credential in persisted JSON.
 */
export function redactClaudeForwardedSecrets(text: string, secrets: readonly string[]): string {
  let redacted = String(text);
  for (const secret of secrets) {
    if (!secret) continue;
    const forms = new Set<string>();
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

export interface BoundedArtifact {
  content: string;
  truncated: boolean;
  sanitizedBytes: number;
  fullSanitizedSha256: string;
  omittedBytes: number;
}

/**
 * Sanitize and byte-bound one persisted capture. Truncation keeps a head/tail
 * excerpt plus the full sanitized digest so omitted bytes stay auditable.
 */
export function sanitizeAndBoundClaudeArtifact(
  input: unknown,
  maxBytes = 7 * 1024 * 1024,
): BoundedArtifact {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 256) {
    throw new Error(`Invalid artifact byte budget: ${String(maxBytes)}`);
  }
  const sanitized = sanitizedText(input);
  const sanitizedBytes = Buffer.byteLength(sanitized);
  const fullSanitizedSha256 = createHash('sha256').update(sanitized).digest('hex');
  if (sanitizedBytes <= maxBytes) {
    return {
      content: sanitized,
      truncated: false,
      sanitizedBytes,
      fullSanitizedSha256,
      omittedBytes: 0,
    };
  }
  const marker = `\n[TRUNCATED full_sanitized_sha256=${fullSanitizedSha256} sanitized_bytes=${sanitizedBytes}]\n`;
  const available = Math.max(0, maxBytes - Buffer.byteLength(marker));
  const headBudget = Math.floor(available * 0.6);
  const head = prefixWithinBytes(sanitized, headBudget);
  const tail = suffixWithinBytes(sanitized, available - headBudget);
  const content = `${head}${marker}${tail}`;
  return {
    content,
    truncated: true,
    sanitizedBytes,
    fullSanitizedSha256,
    omittedBytes: sanitizedBytes - Buffer.byteLength(head) - Buffer.byteLength(tail),
  };
}
