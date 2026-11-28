import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { atomicWrite } from '@harnessmith/shared/filesystem/atomic-write';

export function atomicWriteMany(
  entries: Array<{ path: string; content: string; mode?: number }>,
): void {
  const snapshots = entries.map(({ path }) =>
    existsSync(path)
      ? { existed: true, content: readFileSync(path, 'utf8'), mode: statSync(path).mode & 0o777 }
      : { existed: false, content: '', mode: 0o644 },
  );
  const completed: Array<{
    entry: (typeof entries)[number];
    snapshot: (typeof snapshots)[number];
  }> = [];
  try {
    for (const [index, entry] of entries.entries()) {
      const snapshot = snapshots[index];
      if (!snapshot) throw new Error(`Missing write snapshot: ${entry.path}`);
      atomicWrite(entry.path, entry.content, entry.mode ?? snapshot.mode);
      completed.push({ entry, snapshot });
    }
  } catch (error) {
    const rollbackErrors: string[] = [];
    for (const { entry, snapshot } of completed.reverse()) {
      try {
        if (snapshot.existed) atomicWrite(entry.path, snapshot.content, snapshot.mode);
        else rmSync(entry.path, { force: true });
      } catch (rollbackError) {
        rollbackErrors.push(`${entry.path}: ${String(rollbackError)}`);
      }
    }
    if (rollbackErrors.length > 0) {
      throw new Error(
        `Atomic write failed and rollback was incomplete: ${String(error)}; unresolved paths: ${rollbackErrors.join('; ')}`,
        { cause: error instanceof Error ? error : undefined },
      );
    }
    throw error;
  }
}

export function writeIfMissing(path: string, content: string, mode = 0o644): boolean {
  if (existsSync(path)) return false;
  atomicWrite(path, content, mode);
  return true;
}
