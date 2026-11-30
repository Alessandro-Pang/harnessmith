import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Runtime } from '../../../types.js';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { backupRegistryRoot } from '../../memory/project/project-registry-files.js';
import {
  inspectProjectBackup,
  parsePortableMemoryRecord,
  parsePortableProfileRecord,
} from '../bundle/backup-contract.js';
import { profileIdentityKey, recordIdentityKey, syncStateRoot } from '../sync/sync-contract.js';
import type { ForgetArtifacts } from './forget-plan-artifacts.js';

type ForgetConflicts = Array<{ path: string; reasonCode: string }>;

/**
 * Directory/fetch scan budget. Reaching it must block with recovery-required:
 * a silently truncated scan cannot prove zero residue, so it is never skipped.
 */
const scanLimit = 512;

function assertScanBudget(count: number, path: string, conflicts?: ForgetConflicts): void {
  if (count > scanLimit) {
    conflicts?.push({ path, reasonCode: 'recovery-required' });
  }
}

/** Classify one staging copy: rebuildable cache, or recovery-required block. */
function classifyStagingCopy(
  stateRoot: string,
  dir: string,
  artifacts: ForgetArtifacts,
  conflicts?: ForgetConflicts,
): void {
  artifacts.bundles.push(`sync-staging:${dir}`);
  const journalPath = join(syncStateRoot(stateRoot), 'journal', `${dir}.json`);
  if (!existsSync(journalPath)) return;
  try {
    const journal = JSON.parse(
      readBoundedRegularFile(journalPath, {
        maxBytes: 256 * 1024,
        subject: 'Forget staging journal scan',
      }).content,
    ) as { status?: string };
    if (
      journal.status === 'controls-applied' ||
      journal.status === 'records-committed' ||
      journal.status === 'rollback-incomplete'
    ) {
      conflicts?.push({ path: `sync-staging/${dir}`, reasonCode: 'recovery-required' });
    }
  } catch {
    artifacts.bundles.push(`sync-staging:${dir} (unreadable)`);
    conflicts?.push({ path: `sync-staging/${dir}`, reasonCode: 'recovery-required' });
  }
}

function scanStagingCopies(
  runtime: Runtime,
  targetKeys: ReadonlySet<string>,
  artifacts: ForgetArtifacts,
  conflicts?: ForgetConflicts,
): void {
  const stagingRoot = join(syncStateRoot(runtime.stateRoot), 'staging');
  if (!existsSync(stagingRoot)) return;
  const entries = readdirSync(stagingRoot, { withFileTypes: true });
  assertScanBudget(entries.length, 'sync-staging', conflicts);
  for (const entry of entries.slice(0, scanLimit)) {
    const dir = entry.name;
    if (!entry.isDirectory()) {
      artifacts.bundles.push(`sync-staging:${dir} (unreadable)`);
      conflicts?.push({ path: `sync-staging/${dir}`, reasonCode: 'recovery-required' });
      continue;
    }
    const proposalPath = join(stagingRoot, dir, 'proposal.json');
    if (!existsSync(proposalPath)) {
      // A crash between the resource writes and the proposal write leaves real
      // staged bytes without an authorization proposal. Non-empty staging
      // cannot prove zero residue: fail closed instead of skipping it.
      if (readdirSync(join(stagingRoot, dir)).length > 0) {
        artifacts.bundles.push(`sync-staging:${dir} (no-proposal)`);
        conflicts?.push({ path: `sync-staging/${dir}`, reasonCode: 'recovery-required' });
      }
      continue;
    }
    try {
      const proposal = JSON.parse(
        readBoundedRegularFile(proposalPath, {
          maxBytes: 1024 * 1024,
          subject: 'Forget staging scan',
        }).content,
      ) as { records?: Array<{ key?: string }> };
      const carriesTarget = (proposal.records ?? []).some(
        (record) => record.key && targetKeys.has(record.key),
      );
      if (carriesTarget) classifyStagingCopy(runtime.stateRoot, dir, artifacts, conflicts);
    } catch {
      artifacts.bundles.push(`sync-staging:${dir} (unreadable)`);
      conflicts?.push({ path: `sync-staging/${dir}`, reasonCode: 'recovery-required' });
    }
  }
}

function scanFetchCaches(
  runtime: Runtime,
  targetKeys: ReadonlySet<string>,
  artifacts: ForgetArtifacts,
  conflicts?: ForgetConflicts,
): void {
  const fetchRoot = join(backupRegistryRoot(runtime.stateRoot), 'fetches');
  if (!existsSync(fetchRoot)) return;
  const entries = readdirSync(fetchRoot).filter(
    (entry) => !entry.startsWith('.') && entry !== 'empty-hooks',
  );
  assertScanBudget(entries.length, 'git-fetch-cache', conflicts);
  for (const entry of entries.slice(0, scanLimit)) {
    // Content-level detection: only caches that actually carry a target
    // identity are cleaned; an unreadable cache cannot prove zero residue
    // and blocks with recovery-required.
    try {
      const inspected = inspectProjectBackup(join(fetchRoot, entry));
      const carriesTarget = inspected.resources.some((resource) => {
        if (resource.role === 'profile') {
          const profile = parsePortableProfileRecord(resource);
          return targetKeys.has(profileIdentityKey(profile.key));
        }
        if (resource.path.startsWith('records/')) {
          const record = parsePortableMemoryRecord(resource);
          return targetKeys.has(recordIdentityKey(record.namespace, record.memoryId));
        }
        return false;
      });
      if (carriesTarget) artifacts.bundles.push(`git-fetch-cache:${entry}`);
    } catch {
      artifacts.bundles.push(`git-fetch-cache:${entry} (unreadable)`);
      conflicts?.push({ path: `git-fetch-cache/${entry}`, reasonCode: 'recovery-required' });
    }
  }
}

/** Enumerate local bundle/journal copies that carry a target identity. */
export function enumerateLocalCopies(
  runtime: Runtime,
  targetKeys: ReadonlySet<string>,
  artifacts: ForgetArtifacts,
  conflicts?: ForgetConflicts,
): void {
  scanStagingCopies(runtime, targetKeys, artifacts, conflicts);
  const restoresRoot = join(backupRegistryRoot(runtime.stateRoot), 'restores');
  const journalNames = existsSync(restoresRoot)
    ? readdirSync(restoresRoot).filter((name) => name.endsWith('.json'))
    : [];
  assertScanBudget(journalNames.length, 'restore-journals', conflicts);
  for (const name of journalNames.slice(0, scanLimit)) {
    const journalPath = join(restoresRoot, name);
    try {
      const journal = JSON.parse(
        readBoundedRegularFile(journalPath, { maxBytes: 64 * 1024, subject: 'Forget journal scan' })
          .content,
      ) as { appliedKeys?: string[] };
      if ((journal.appliedKeys ?? []).some((key) => targetKeys.has(key))) {
        artifacts.restoreJournals.push(journalPath);
      }
    } catch {
      artifacts.restoreJournals.push(`${journalPath} (unreadable)`);
    }
  }
  scanFetchCaches(runtime, targetKeys, artifacts, conflicts);
}
