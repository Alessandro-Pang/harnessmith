import { createHash } from 'node:crypto';

/**
 * Canonical JSON shared by Memory metadata, profile records and portable
 * bundles (WP1 T01-06). The encoding is frozen by golden vectors:
 *
 * - UTF-8, NFC-normalized strings;
 * - object keys sorted by code-unit order;
 * - arrays keep their order; unordered sets are normalized with
 *   `canonicalSet` (dedupe + sort) before they enter a record;
 * - no insignificant whitespace; file form ends with exactly one LF;
 * - only finite numbers, `-0` normalized to `0`; no undefined/functions.
 */
export function canonicalJsonString(value: unknown): string {
  return encode(value, new WeakSet());
}

export function canonicalJsonFile(value: unknown): string {
  return `${canonicalJsonString(value)}\n`;
}

export function sha256Text(content: string): string {
  return `sha256:${createHash('sha256').update(content, 'utf8').digest('hex')}`;
}

export function canonicalSet(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.normalize('NFC')))].sort();
}

function encode(value: unknown, seen: WeakSet<object>): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value.normalize('NFC'));
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number': {
      if (!Number.isFinite(value)) {
        throw new Error('Canonical JSON rejects non-finite numbers');
      }
      return JSON.stringify(Object.is(value, -0) ? 0 : value);
    }
    case 'object':
      break;
    default:
      throw new Error(`Canonical JSON rejects ${typeof value} values`);
  }
  const object = value as object;
  if (seen.has(object)) throw new Error('Canonical JSON rejects cyclic values');
  seen.add(object);
  try {
    if (Array.isArray(object)) {
      return `[${object.map((item) => encode(item, seen)).join(',')}]`;
    }
    const record = object as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const item = record[key];
      if (item === undefined) continue;
      parts.push(`${JSON.stringify(key.normalize('NFC'))}:${encode(item, seen)}`);
    }
    return `{${parts.join(',')}}`;
  } finally {
    seen.delete(object);
  }
}
