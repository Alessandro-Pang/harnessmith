/**
 * Host-neutral Memory state reader and digests. The before/after state is an
 * independent filesystem/DB observation, never derived from a model transcript.
 * Shared by every Host adapter; the snapshot contract lives in memory-snapshot.
 *
 * Schema 2: when a root carries a managed `metadata.sqlite`, the durable state is
 * read from SQLite through the independent read-only reader (memory-db-reader),
 * because status/relations live in the DB and the raw SQLite bytes also change on
 * diagnostic-only turns (capture events). Legacy/unmanaged roots keep the bounded
 * regular-file observation. The semantic state additionally carries canonical DB
 * row projections so the contract oracle and the independent scorer assert DB rows
 * plus body digests instead of Markdown frontmatter.
 */
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { MemoryContractState } from '../contract/memory-contract-verifier.js';
import type { MemoryFixtureContext } from '../evidence/host-evidence.mjs';
import {
  dbProjectionFiles,
  durableStateFiles,
  isManagedStore,
  readMemoryStore,
} from './memory-db-reader.js';
import { snapshotRegularFileTree } from './memory-snapshot.mjs';
import type { MemoryFileState } from './memory-state-verifier.js';

export function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function stateDigest(state: MemoryFileState): string {
  return digest(JSON.stringify(Object.entries(state.files).sort()));
}

/**
 * Independent fixture identity for the status oracle and the persisted states
 * evidence: the fixture checkout (raw and realpath spellings) plus the central
 * project store root resolved through the managed `.agent-docs` projection — the
 * same independent resolution the state reader uses, never a model-reported path.
 * The runtime canonicalizes scope inputs through the git root and realpath, so the
 * report root of a correctly scoped status command equals this store root.
 */
export function memoryFixtureIdentity(input: {
  repo: string;
  scope: 'global' | 'project';
}): MemoryFixtureContext {
  const { repo, scope } = input;
  let repoRealpath = repo;
  try {
    repoRealpath = realpathSync(repo);
  } catch {
    // Synthetic fixtures may not exist on disk; keep the raw spelling.
  }
  const projection = join(repo, '.agent-docs');
  let storeRoot = projection;
  try {
    storeRoot = realpathSync(projection);
  } catch {
    // Uninitialized/synthetic fixture: the projection path is the prospective root.
  }
  return { version: 1, scope, repo, repoRealpath, storeRoot };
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
  function snapshotTree(
    directory: string,
    prefix: string,
    includeContent = false,
    skipSymlinks = false,
  ) {
    return snapshotRegularFileTree(directory, {
      prefix,
      includeContent,
      skipSymlinks,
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
    // Managed schema-2 store: classify transitions from durable DB records, not
    // raw SQLite bytes (which drift on diagnostic-only capture turns).
    if (isManagedStore(directory)) {
      return { files: durableStateFiles(readMemoryStore(directory), prefix) };
    }
    const tree = snapshotTree(directory, prefix);
    return {
      files: Object.fromEntries(Object.entries(tree).map(([path, entry]) => [path, entry.sha256])),
    };
  }
  function semanticFiles(directory: string): Record<string, string> {
    if (isManagedStore(directory)) {
      const projection = readMemoryStore(directory);
      const files: Record<string, string> = dbProjectionFiles(projection);
      // Keep narrative body content (identity frontmatter + body) for semantic
      // review, but never the raw binary SQLite bytes. A planted fault symlink is
      // observed through the projection's layoutSymlinks, so the body walk skips
      // links instead of crashing the independent reader.
      const tree = snapshotTree(directory, '', true, true);
      for (const [path, entry] of Object.entries(tree)) {
        if (path === 'metadata.sqlite') continue;
        if (typeof entry.content === 'string') files[path] = entry.content;
      }
      return files;
    }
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
