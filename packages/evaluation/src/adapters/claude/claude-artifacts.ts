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
