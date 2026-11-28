import { readdirSync, rmdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertSafePath,
  entryExists,
  isPathInside,
  isSymlink,
} from '@harnessmith/shared/filesystem/path';
import type { Adapter, IgnoreFile, ManagedOutput } from './types.js';

export function ignoreRoot(scope: Adapter, ignore: IgnoreFile): string {
  return ignore.root || scope.home;
}

export function outputRoot(scope: Adapter, output: Pick<ManagedOutput, 'root'>): string {
  return output.root || scope.home;
}

/** Validate a managed output (or its sibling backup) against the root that owns it. */
export function assertSafeOutputPath(
  scope: Adapter,
  output: Pick<ManagedOutput, 'root'>,
  path: string,
): void {
  assertSafePath(outputRoot(scope, output), path);
}

export function assertSafeScopePaths(scope: Adapter): void {
  for (const output of scope.outputs) {
    assertSafeOutputPath(scope, output, output.path);
  }
  assertSafePath(scope.home, scope.record);
  for (const ignore of scope.localIgnoreFiles || []) {
    assertSafePath(ignoreRoot(scope, ignore), ignore.path);
  }
}

/** Remove empty directories created only to hold managed outputs, while retaining their roots. */
export function pruneEmptyDirectories(candidates: Array<{ path: string; root: string }>): void {
  for (const { path, root } of candidates) {
    if (resolve(path) === resolve(root) || !isPathInside(resolve(root), resolve(path))) continue;
    if (!entryExists(path) || isSymlink(path) || readdirSync(path).length > 0) continue;
    assertSafePath(root, path);
    rmdirSync(path);
  }
}
