import { readFileSync, statSync } from 'node:fs';
import { atomicWrite } from '@harnessmith/shared/filesystem/atomic-write';
import { entryExists } from '@harnessmith/shared/filesystem/path';
import { removeExact } from './files.js';
import type { Snapshot } from './types.js';

/** Generic content snapshots used by every write path that must roll back on failure. */
export function snapshotFiles(files: Array<{ path: string }>): Snapshot[] {
  return files.map(({ path }) => {
    // One lstat-based existence probe avoids a TOCTOU window between three existsSync calls.
    const existed = entryExists(path);
    return {
      path,
      existed,
      content: existed ? readFileSync(path, 'utf8') : null,
      mode: existed ? statSync(path).mode & 0o777 : 0o644,
    };
  });
}

export function restoreSnapshots(snapshots: Snapshot[]): void {
  for (const snapshot of snapshots) {
    if (snapshot.existed && snapshot.content !== null)
      atomicWrite(snapshot.path, snapshot.content, snapshot.mode);
    else removeExact(snapshot.path);
  }
}
