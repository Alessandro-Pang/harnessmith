import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  opendirSync,
  openSync,
  readFileSync,
} from 'node:fs';
import { resolve } from 'node:path';

export function readBackupFile(path: string, maxBytes: number, subject: string): Buffer {
  const entry = lstatSync(path);
  if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1 || entry.size > maxBytes) {
    throw new Error(`${subject} is not a bounded non-linked regular file: ${path}`);
  }
  const descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const before = fstatSync(descriptor);
    if (
      !before.isFile() ||
      before.dev !== entry.dev ||
      before.ino !== entry.ino ||
      before.nlink !== 1
    ) {
      throw new Error(`${subject} changed before it could be read: ${path}`);
    }
    const content = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs ||
      after.nlink !== 1
    ) {
      throw new Error(`${subject} changed while being read: ${path}`);
    }
    if (content.length > maxBytes) throw new Error(`${subject} exceeds ${maxBytes} bytes: ${path}`);
    return content;
  } finally {
    closeSync(descriptor);
  }
}

export function discoverBackupFiles(root: string): string[] {
  const discovered: string[] = [];
  const deadline = Date.now() + 10_000;
  const pending = [{ path: root, depth: 0 }];
  while (pending.length > 0) {
    const item = pending.pop();
    if (!item) continue;
    if (Date.now() > deadline) throw new Error('Backup discovery time budget exceeded');
    if (item.depth > 32) throw new Error('Backup discovery depth budget exceeded');
    if (discovered.length > 10_000) throw new Error('Backup discovery entry budget exceeded');
    const directory = opendirSync(item.path);
    try {
      for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
        const path = resolve(item.path, entry.name);
        const stat = lstatSync(path);
        if (stat.isSymbolicLink()) throw new Error(`Backup contains a symlink: ${path}`);
        if (stat.isDirectory()) pending.push({ path, depth: item.depth + 1 });
        else if (!stat.isFile() || stat.nlink !== 1) {
          throw new Error(`Backup contains a non-regular or hardlinked file: ${path}`);
        } else {
          discovered.push(path);
        }
      }
    } finally {
      directory.closeSync();
    }
  }
  return discovered.sort();
}
