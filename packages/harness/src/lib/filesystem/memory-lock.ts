import { assertSafePath } from '@harnessmith/shared/filesystem/path';
import { withExclusiveDirectoryLock } from './exclusive-lock.js';
import { withUserDataCoordinationLocks } from './user-data-lock.js';

export function withMemoryLock<T>(
  root: string,
  operation: (state: { rootExisted: boolean }) => T,
  inheritedKeys: string[] = [],
  options: { directoryMode?: number; requireExisting?: boolean } = {},
): T {
  assertSafePath(root, root);
  return withUserDataCoordinationLocks([root], inheritedKeys, () =>
    withExclusiveDirectoryLock(
      root,
      'Memory',
      (state) => {
        if (options.requireExisting && !state.rootExisted) {
          throw new Error(`Memory root does not exist: ${root}`);
        }
        return operation(state);
      },
      {
        ...(options.directoryMode === undefined ? {} : { directoryMode: options.directoryMode }),
        cleanupEmptyRootOnFailure: Boolean(options.requireExisting),
      },
    ),
  );
}
