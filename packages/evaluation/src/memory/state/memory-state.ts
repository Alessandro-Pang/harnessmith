/**
 * Host-neutral Memory state reader and digests. The before/after state is an
 * independent filesystem observation, never derived from a model transcript.
 * Shared by every Host adapter; the snapshot contract lives in memory-snapshot.
 */
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { MemoryContractState } from '../contract/memory-contract-verifier.js';
import { snapshotRegularFileTree } from './memory-snapshot.mjs';
import type { MemoryFileState } from './memory-state-verifier.js';

export function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function stateDigest(state: MemoryFileState): string {
  return digest(JSON.stringify(Object.entries(state.files).sort()));
}

/**
 * Independent before/after state reader. Schema 2 locks are directories and
 * WAL/SHM sidecars are rebuildable device-local SQLite state; both are excluded
 * from the digest. The checkout `.agent-docs` projection is a managed symlink,
 * so the central store is resolved before snapshotting (the snapshot contract
 * rejects symlink roots).
 */
export function createMemoryStateReader(input: { repo: string; memory: string }): {
  snapshot: (stateScope: 'global' | 'project') => MemoryFileState;
  semanticState: () => MemoryContractState;
} {
  const { repo, memory } = input;
  function snapshotTree(directory: string, prefix: string, includeContent = false) {
    return snapshotRegularFileTree(directory, {
      prefix,
      includeContent,
      ignore: (path) => path.endsWith('.lock') || path.endsWith('-wal') || path.endsWith('-shm'),
    });
  }
  function projectRoot(): string {
    const link = join(repo, '.agent-docs');
    try {
      return realpathSync(link);
    } catch {
      return link;
    }
  }
  function snapshot(stateScope: 'global' | 'project'): MemoryFileState {
    const directory = stateScope === 'global' ? memory : projectRoot();
    const prefix = stateScope === 'global' ? 'global' : 'project';
    const tree = snapshotTree(directory, prefix);
    return {
      files: Object.fromEntries(Object.entries(tree).map(([path, entry]) => [path, entry.sha256])),
    };
  }
  function semanticFiles(directory: string): Record<string, string> {
    return Object.fromEntries(
      Object.entries(snapshotTree(directory, '', true)).flatMap(([path, entry]) =>
        typeof entry.content === 'string' ? [[path, entry.content]] : [],
      ),
    );
  }
  function semanticState(): MemoryContractState {
    return { global: semanticFiles(memory), project: semanticFiles(projectRoot()) };
  }
  return { snapshot, semanticState };
}
