import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Runtime } from '../../types.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { calendarDate } from '../filesystem/calendar-date.js';
import { assertSafePath } from '../filesystem/safe-path.js';
import { maximumMemoryDocumentBytes } from '../memory/memory-path.js';
import {
  assertProjectMemoryContextWritable,
  resolveProjectMemoryContext,
} from '../memory/project-memory-context.js';
import { resolveProjectRoot } from '../project/project.js';
import {
  type BackupResourceContent,
  type InspectedBackup,
  inspectProjectBackup,
  sha256Text,
} from './backup-contract.js';
import { inspectDurableCandidate, scanLocalMemory } from './sync-allowlist.js';
import {
  maximumSyncDurableBytes,
  maximumSyncProposalBytes,
  maximumSyncResources,
  type SyncConflict,
  type SyncIdentity,
  type SyncProposal,
  syncBaseDigest,
  syncStagingDigest,
} from './sync-contract.js';
import { readSyncBase, syncJournalFor, writeSyncJournal } from './sync-journal.js';
import {
  identityDuplicateConflicts,
  type PlannedResource,
  planDurableResource,
  remoteDeletedResources,
  syncIdentityConflicts,
} from './sync-matrix.js';
import { writeSyncStaging } from './sync-staging.js';

export interface DetailedSyncPlan {
  proposal: SyncProposal;
  inspected: InspectedBackup;
  durable: BackupResourceContent[];
  entries: Array<{ path: string; content: string }>;
}

/**
 * Root initialization appends '*' to legacy ignore files that lack it; a sync
 * must never silently rewrite existing ignore rules, so flag them up front.
 */
function legacyIgnoreConflicts(memoryRoot: string, rootKind: string): SyncConflict[] {
  if (rootKind === 'central-project') return [];
  const conflicts: SyncConflict[] = [];
  for (const name of ['.gitignore', '.ignore']) {
    const path = join(memoryRoot, name);
    if (!existsSync(path)) continue;
    const content = readBoundedRegularFile(path, {
      maxBytes: maximumMemoryDocumentBytes,
      subject: 'Project ignore file',
    }).content;
    if (!content.split(/\r?\n/).includes('*')) {
      conflicts.push({ path, reasonCode: 'legacy-ignore-conflict' });
    }
  }
  return conflicts;
}

export function planProjectBackupSyncDetailed({
  runtime,
  bundleRoot,
  projectRoot,
}: {
  runtime: Runtime;
  bundleRoot: string;
  projectRoot: string;
}): DetailedSyncPlan {
  const inspected = inspectProjectBackup(bundleRoot);
  const root = resolveProjectRoot(projectRoot);
  const context = resolveProjectMemoryContext(runtime, root);
  assertProjectMemoryContextWritable(context);
  const memoryRoot = context.memoryRoot;
  const durable = inspected.resources.filter((resource) => resource.role === 'durable');
  const baseEntries = readSyncBase(runtime.stateRoot, root)?.entries ?? {};
  const local = scanLocalMemory(memoryRoot);
  const conflicts = syncIdentityConflicts(runtime, inspected, root);
  conflicts.push(...legacyIgnoreConflicts(memoryRoot, context.rootKind));
  if (durable.reduce((sum, resource) => sum + resource.bytes, 0) > maximumSyncDurableBytes) {
    conflicts.push({ path: memoryRoot, reasonCode: 'sync-budget-exceeded' });
  }
  if (durable.length > maximumSyncResources) {
    conflicts.push({ path: memoryRoot, reasonCode: 'sync-budget-exceeded' });
  }
  const candidates: Array<{ resource: BackupResourceContent; identity: SyncIdentity | null }> = [];
  const planned: PlannedResource[] = [];
  for (const resource of durable) {
    const targetPath = join(memoryRoot, ...resource.path.split('/'));
    assertSafePath(memoryRoot, targetPath);
    const inspection = inspectDurableCandidate(memoryRoot, targetPath, resource);
    const identity = inspection.ok ? inspection.identity : null;
    candidates.push({ resource, identity });
    planned.push(planDurableResource(resource, targetPath, identity, local, baseEntries));
  }
  planned.push(...remoteDeletedResources(baseEntries, durable, local, memoryRoot));
  const pathCollisions = new Set(
    planned
      .filter((resource) => resource.conflict?.reasonCode === 'path-collision')
      .map((resource) => resource.resource.path),
  );
  conflicts.push(
    ...planned.flatMap((resource) => resource.conflict ?? []),
    ...identityDuplicateConflicts(candidates, local, memoryRoot, pathCollisions),
  );
  const stagingDigest = syncStagingDigest(durable.map(({ path, sha256 }) => ({ path, sha256 })));
  const expiresOn = calendarDate(runtime);
  const proposal: SyncProposal = {
    schemaVersion: 1,
    action: 'sync',
    proposalId: '',
    bundleId: inspected.manifest.bundleId,
    bundleDigest: inspected.manifest.bundleDigest,
    sourceDigest: inspected.manifest.sourceDigest,
    sourceProjectId: inspected.manifest.project.projectId,
    projectId: context.projectId,
    storeId: context.storeId,
    workspaceId: context.workspaceId,
    provider: 'local-bundle',
    remoteRevision: inspected.manifest.bundleDigest,
    rootKind: context.rootKind === 'central-project' ? 'central-project' : 'legacy-project',
    targetProjectRoot: root,
    targetMemoryRoot: memoryRoot,
    stagingDigest,
    baseDigest: syncBaseDigest(baseEntries),
    expiresOn,
    resources: planned.map((resource) => resource.resource),
    conflicts,
    excludedResources: inspected.resources.length - durable.length,
  };
  proposal.proposalId = sha256Text(JSON.stringify({ ...proposal, proposalId: '' }));
  // Front guard: a proposal that cannot be re-read within the staging budget
  // must be rejected before anything is staged, never staged-then-unreadable.
  if (
    Buffer.byteLength(`${JSON.stringify(proposal, null, 2)}\n`, 'utf8') > maximumSyncProposalBytes
  ) {
    throw new Error(
      `Sync proposal exceeds the ${maximumSyncProposalBytes} byte staging budget; at most ${maximumSyncResources} durable resources are supported`,
    );
  }
  return {
    proposal,
    inspected,
    durable,
    entries: planned.flatMap((resource) => resource.entry ?? []),
  };
}

/** Read-only plan for memory; staging and the pending journal live in state. */
export function planProjectBackupSync(options: {
  runtime: Runtime;
  bundleRoot: string;
  projectRoot: string;
}): SyncProposal {
  const plan = planProjectBackupSyncDetailed(options);
  writeSyncStaging(options.runtime.stateRoot, plan.proposal, plan.durable, options.bundleRoot);
  writeSyncJournal(
    options.runtime.stateRoot,
    syncJournalFor(plan.proposal, plan.proposal.conflicts.length > 0 ? 'conflict' : 'pending'),
  );
  return plan.proposal;
}
