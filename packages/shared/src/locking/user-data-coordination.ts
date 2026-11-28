import { existsSync, lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { sha256Hex } from '../text/sha256.js';

function userScope(): string {
  try {
    const user = userInfo();
    return sha256Hex(`${user.uid}:${user.username}`).slice(0, 16);
  } catch {
    return sha256Hex(homedir()).slice(0, 16);
  }
}

function canonicalRoot(input: string): string {
  let existing = resolve(input);
  const missing: string[] = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    missing.unshift(basename(existing));
    existing = parent;
  }
  const canonical = existsSync(existing) ? realpathSync.native(existing) : existing;
  const path = resolve(canonical, ...missing).normalize('NFC');
  return process.platform === 'win32' || process.platform === 'darwin'
    ? path.toLocaleLowerCase('en-US')
    : path;
}

function lockNamespace(): string {
  let base = '/tmp';
  let expectedUid: number | undefined;
  try {
    const user = userInfo();
    expectedUid = typeof user.uid === 'number' && user.uid >= 0 ? user.uid : undefined;
    if (process.platform === 'win32') base = join(user.homedir, 'AppData', 'Local', 'Temp');
  } catch {
    if (process.platform === 'win32') base = homedir();
  }
  const namespace = join(base, `harnessmith-user-data-locks-${userScope()}`);
  mkdirSync(namespace, { recursive: true, mode: 0o700 });
  const entry = lstatSync(namespace);
  if (!entry.isDirectory() || entry.isSymbolicLink()) {
    throw new Error(`Unsafe user-data lock namespace: ${namespace}`);
  }
  if (expectedUid !== undefined && statSync(namespace).uid !== expectedUid) {
    throw new Error(`User-data lock namespace has an unexpected owner: ${namespace}`);
  }
  return namespace;
}

export function userDataCoordinationTargets(roots: string[]): Array<{
  root: string;
  key: string;
  target: string;
}> {
  const namespace = lockNamespace();
  return [...new Set(roots.map(canonicalRoot))].sort().map((root) => {
    const key = sha256Hex(root);
    return { root, key, target: join(namespace, key) };
  });
}
