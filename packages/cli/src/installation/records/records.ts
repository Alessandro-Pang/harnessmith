import { basename, dirname, resolve, sep } from 'node:path';
import { errorMessage } from '@kyrbis/shared/errors/error-message';
import { isUnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { digestPath } from '@kyrbis/shared/filesystem/digest';
import { entryExists } from '@kyrbis/shared/filesystem/path';
import { KyrbisError } from '../../shared/errors.js';
import { readJson } from '../../shared/files.js';
import { assertSafeOutputPath, assertSafeScopePaths } from '../../shared/safe-path.js';
import type {
  Adapter,
  InstallPlan,
  InstallRecord,
  InstallTargetState,
  ManagedOutput,
  OutputAction,
  PlannedOutput,
} from '../../shared/types.js';
import { validateRecord } from './record-validation.js';

export const managedBlockMarker = 'kyrbis managed files';

/** Look up the contract entry for a recorded path; unknown paths fail closed. */
export function outputSpec(scope: Adapter, path: string): ManagedOutput {
  const found = scope.outputs.find((output) => output.path === path);
  if (!found) {
    throw new KyrbisError(
      'INTEGRITY_ERROR',
      `Managed output is outside the ${scope.label} contract: ${path}`,
      3,
    );
  }
  return found;
}

export function assertScopeContract(scope: Adapter): void {
  const home = resolve(scope.home);
  const inside = (root: string, path: string): boolean => {
    const target = resolve(path);
    return target === root || target.startsWith(`${root}${sep}`);
  };
  const paths = [
    ...scope.outputs.map((output) => ({
      root: resolve(output.root || scope.home),
      path: output.path,
    })),
    { root: home, path: scope.record },
  ];
  for (const { root, path } of paths) {
    if (!inside(root, path)) throw new Error(`${scope.label} path escapes its root: ${path}`);
  }
  assertSafeScopePaths(scope);
}

export function readInstallRecordAt(scope: Adapter, recordPath: string): InstallRecord | null {
  assertScopeContract(scope);
  const resolvedRecordPath = resolve(recordPath);
  const validRecordPath =
    resolvedRecordPath === scope.record ||
    (dirname(resolvedRecordPath) === dirname(scope.record) &&
      basename(resolvedRecordPath).startsWith(`${basename(scope.record)}.backup-`));
  if (!validRecordPath)
    throw new KyrbisError(
      'INTEGRITY_ERROR',
      `Installation record path escapes its contract: ${recordPath}`,
      3,
    );
  try {
    const record = readJson(resolvedRecordPath) as InstallRecord | null;
    if (!record) return null;
    validateRecord(scope, record);
    return record;
  } catch (error) {
    if (error instanceof KyrbisError) throw error;
    // Preserve the unified fail-closed schema payload (all five fields) instead of wrapping it
    // into a generic integrity message that would drop artifact/foundVersion/expectedVersion.
    if (isUnsupportedSchemaError(error)) throw error;
    throw new KyrbisError(
      'INTEGRITY_ERROR',
      `Invalid installation record ${resolvedRecordPath}: ${errorMessage(error)}`,
      3,
      { cause: error instanceof Error ? error : undefined },
    );
  }
}

export function readInstallRecord(scope: Adapter): InstallRecord | null {
  return readInstallRecordAt(scope, scope.record);
}

export function assertNonOverlappingAdapters(adapters: Adapter[]): void {
  const ownership = adapters.flatMap((adapter) => [
    ...adapter.outputs.map(({ path, peers }) => ({
      adapter: adapter.name,
      path: resolve(path),
      peers: (peers ?? []) as readonly string[],
    })),
    { adapter: adapter.name, path: resolve(adapter.record), peers: [] as readonly string[] },
  ]);
  for (const [index, left] of ownership.entries()) {
    for (const right of ownership.slice(index + 1)) {
      if (left.adapter === right.adapter) continue;
      if (left.path === right.path) {
        // Declared shared canonical instruction targets are written once and peer-protected;
        // both sides must name each other. Any other exact or nested overlap fails closed.
        if (left.peers.includes(right.adapter) && right.peers.includes(left.adapter)) continue;
      }
      const overlaps =
        left.path === right.path ||
        left.path.startsWith(`${right.path}${sep}`) ||
        right.path.startsWith(`${left.path}${sep}`);
      if (overlaps) {
        throw new KyrbisError(
          'SAFETY_CONFLICT',
          `Agent destinations overlap: ${left.adapter} ${left.path} conflicts with ${right.adapter} ${right.path}`,
          3,
        );
      }
    }
  }
}

/**
 * Another installed adapter that still owns this shared canonical output path. Only
 * adapters declared as peers of the output are consulted; unknown paths fail closed.
 */
export function sharedPeerOwner(
  output: ManagedOutput,
  peers: Adapter[],
  exclude: ReadonlySet<string> = new Set(),
): { adapter: Adapter; checksum: string } | null {
  for (const peer of peers) {
    if (!output.peers?.includes(peer.name) || exclude.has(peer.name)) continue;
    const owned = readInstallRecord(peer)?.outputs.find(({ path }) => path === output.path);
    if (owned) return { adapter: peer, checksum: owned.checksum };
  }
  return null;
}

function outputState(
  scope: Adapter,
  output: ManagedOutput,
  record: InstallRecord | null,
  peers: Adapter[],
): { action: OutputAction; state: InstallTargetState } {
  assertSafeOutputPath(scope, output, output.path);
  if (!entryExists(output.path)) return { action: 'create', state: 'missing' };
  const managed = record?.outputs.find((item) => item.path === output.path);
  if (managed) {
    if (managed.checksum === digestPath(output.path)) {
      return { action: 'replace-managed', state: 'managed' };
    }
    return { action: 'conflict', state: 'modified' };
  }
  const peer = sharedPeerOwner(output, peers);
  if (peer) {
    // A peer-owned identical file is already managed content; differing content is modified.
    if (peer.checksum === digestPath(output.path)) {
      return { action: 'replace-managed', state: 'managed' };
    }
    return { action: 'conflict', state: 'modified' };
  }
  return { action: 'conflict', state: 'unmanaged' };
}

export function plannedOutputs(
  scope: Adapter,
  record: InstallRecord | null,
  peers: Adapter[] = [],
): PlannedOutput[] {
  return scope.outputs.map((output) => ({
    path: output.path,
    ...outputState(scope, output, record, peers),
  }));
}

export function describeInstall(adapter: Adapter, peers: Adapter[] = []): InstallPlan {
  const record = readInstallRecord(adapter);
  return {
    adapter: adapter.name,
    home: adapter.home,
    record: adapter.record,
    capabilities: adapter.capabilities,
    instructions: adapter.instructions.map(({ path }) => path),
    initializeGlobalMemory: true,
    userData: adapter.userData,
    outputs: plannedOutputs(adapter, record, peers),
  };
}
