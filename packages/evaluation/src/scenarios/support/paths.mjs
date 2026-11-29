import { mkdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * @template T
 * @param {string} path
 * @param {unknown} payload
 * @param {(path: string) => T} invoke
 * @returns {T}
 */
export function withEphemeralJsonPayload(path, payload, invoke) {
  if (typeof invoke !== 'function') throw new TypeError('invoke must be a function');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    flag: 'wx',
    mode: 0o600,
  });
  try {
    return invoke(path);
  } finally {
    unlinkSync(path);
  }
}

/** @param {unknown} left @param {unknown} right */
export function sameCanonicalPath(left, right) {
  if (typeof left !== 'string' || !left || typeof right !== 'string' || !right) return false;
  try {
    return realpathSync.native(resolve(left)) === realpathSync.native(resolve(right));
  } catch {
    return resolve(left) === resolve(right);
  }
}
