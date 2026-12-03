/**
 * Shared byte budget for persisted reasoning command-trace output. Both Host
 * observers run every structural identification on exactly the persisted
 * (sanitized/bounded) bytes the independent scorer recomputes from, so a long
 * legitimate output can never pass the observer and fail the scorer. Bounding
 * stays within the fixed 8KiB budget: when structural evidence strings (the
 * section heading/marker) occur past the prefix cut, small windows around
 * their first occurrence are preserved alongside a head and tail window, and
 * the truncation footer still attests the sha256/byte length of the complete
 * sanitized output.
 */
import { createHash } from 'node:crypto';

const budgetBytes = 8192;
const spanSeparator = '\n[…]\n';
const evidencePadding = 32;

function sanitizeTraceOutput(input: string): string {
  return String(input)
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/giu,
      '[REDACTED PRIVATE KEY]',
    )
    .replace(/(authorization\s*:\s*bearer\s+)[^\s"']+/giu, '$1[REDACTED]')
    .replace(
      /("(?:access[_-]?token|refresh[_-]?token|api[_-]?key|password|secret|cookie)"\s*:\s*")[^"]*(")/giu,
      '$1[REDACTED]$2',
    )
    .replace(
      /\b(?:token|secret|password|cookie|api[_-]?key)=[^\s&]+/giu,
      (value) => `${value.split('=')[0]}=[REDACTED]`,
    );
}

function byteLength(value: string): number {
  return Buffer.byteLength(value);
}

/** Longest prefix of `value` within `maxBytes`, never splitting a code point. */
function prefixWithinBytes(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  if (byteLength(value) <= maxBytes) return value;
  let low = 0;
  let high = value.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (byteLength(value.slice(0, middle)) <= maxBytes) low = middle;
    else high = middle - 1;
  }
  return value.slice(0, low);
}

/** Longest suffix of `value` within `maxBytes`, never splitting a code point. */
function suffixWithinBytes(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  if (byteLength(value) <= maxBytes) return value;
  let low = 0;
  let high = value.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (byteLength(value.slice(value.length - middle)) <= maxBytes) low = middle;
    else high = middle - 1;
  }
  return value.slice(value.length - low);
}

type Span = { start: number; end: number };

function mergeSpans(spans: Span[]): Span[] {
  const sorted = [...spans].sort((left, right) => left.start - right.start);
  const merged: Span[] = [];
  for (const span of sorted) {
    const last = merged[merged.length - 1];
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else merged.push({ ...span });
  }
  return merged;
}

/**
 * Sanitize and bound one trace output within the shared byte budget. Without
 * `preserve` strings the result is a byte-exact prefix plus the truncation
 * footer; with them, windows around the first occurrence of each found string
 * are kept inside the budget so structural evidence past the prefix cut
 * survives identically for the observer and the scorer.
 */
export function boundTraceOutput(input: string, preserve: readonly string[] = []): string {
  const sanitized = sanitizeTraceOutput(input);
  const totalBytes = byteLength(sanitized);
  if (totalBytes <= budgetBytes) return sanitized;
  const hash = createHash('sha256').update(sanitized).digest('hex');
  const footer = `\n[TRUNCATED sha256=${hash} bytes=${totalBytes}]`;
  const contentBudget = budgetBytes - byteLength(footer);
  const spans: Span[] = [];
  for (const needle of preserve) {
    if (!needle) continue;
    const index = sanitized.indexOf(needle);
    if (index < 0) continue;
    spans.push({
      start: Math.max(0, index - evidencePadding),
      end: Math.min(sanitized.length, index + needle.length + evidencePadding),
    });
  }
  const merged = mergeSpans(spans);
  const evidenceText = merged
    .map(({ start, end }) => sanitized.slice(start, end))
    .join(spanSeparator);
  const separatorBytes = byteLength(spanSeparator);
  if (merged.length === 0 || byteLength(evidenceText) + 2 * separatorBytes >= contentBudget) {
    return prefixWithinBytes(sanitized, contentBudget) + footer;
  }
  const windowBudget = contentBudget - byteLength(evidenceText) - 2 * separatorBytes;
  const head = prefixWithinBytes(sanitized, Math.floor(windowBudget / 2));
  // Evidence already inside the head window is not repeated; a tail overlap
  // only duplicates a few bounded bytes and never breaks the budget.
  const clipped = merged
    .map(({ start, end }) => ({ start: Math.max(start, head.length), end }))
    .filter(({ start, end }) => start < end);
  const clippedText = clipped
    .map(({ start, end }) => sanitized.slice(start, end))
    .join(spanSeparator);
  const tailBudget =
    contentBudget - byteLength(head) - byteLength(clippedText) - 2 * separatorBytes;
  const tail = suffixWithinBytes(sanitized, tailBudget);
  const parts = [head, clippedText, tail].filter((part) => part.length > 0);
  return parts.join(spanSeparator) + footer;
}
