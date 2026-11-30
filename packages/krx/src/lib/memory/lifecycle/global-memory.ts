import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import type { Runtime } from '../../../types.js';
import { withMemoryLock } from '../../filesystem/locking/memory-lock.js';
import { storageDbPath } from '../storage/storage-db.js';
import { initializeStorageRootUnlocked, storageDirectoryMode } from '../storage/storage-layout.js';

export interface GlobalMemoryInitialization {
  created: string[];
  action: 'initialized' | 'unchanged';
}

/**
 * Schema 2 global Memory initialization: the personal root is a managed
 * SQLite/Markdown layout. No `README.md`/`core.md`/`profile.md` fact source is
 * generated; the current profile lives in `profile_entries` and Core is a
 * derived projection. Legacy roots fail closed inside the storage owner.
 */
export function withGlobalMemoryTransaction<T>(
  runtime: Runtime,
  operation: (initialization: GlobalMemoryInitialization) => T,
  inheritedLockKeys: string[] = [],
): T {
  assertSafePath(runtime.memoryHome, runtime.memoryHome);
  if (existsSync(runtime.memoryHome) && !lstatSync(runtime.memoryHome).isDirectory()) {
    throw new Error(`Global memory root must be a directory: ${runtime.memoryHome}`);
  }
  return withMemoryLock(
    runtime.memoryHome,
    () => {
      const initialization = initializeStorageRootUnlocked(runtime.memoryHome);
      const created =
        initialization.action === 'initialized'
          ? [
              storageDbPath(runtime.memoryHome),
              join(runtime.memoryHome, 'content'),
              join(runtime.memoryHome, 'staging'),
              join(runtime.memoryHome, 'recovery'),
            ]
          : [];
      return operation({ created, action: initialization.action });
    },
    inheritedLockKeys,
    { directoryMode: storageDirectoryMode },
  );
}

export function initializeGlobalMemory(
  runtime: Runtime,
  inheritedLockKeys: string[] = [],
): GlobalMemoryInitialization {
  return withGlobalMemoryTransaction(
    runtime,
    (initialization) => initialization,
    inheritedLockKeys,
  );
}
