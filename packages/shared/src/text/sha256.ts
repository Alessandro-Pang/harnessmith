import { createHash } from 'node:crypto';

/** Raw SHA-256 hex of a string, without any namespace prefix. */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** SHA-256 hex carrying the stable `sha256:` content-digest prefix. */
export function sha256Prefixed(value: string): string {
  return `sha256:${sha256Hex(value)}`;
}
