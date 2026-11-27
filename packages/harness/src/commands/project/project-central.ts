import { initializeCentralStore } from '../../lib/memory/central-store.js';
import {
  applyProjectMemoryMigration,
  planProjectMemoryMigration,
  rollbackProjectMemoryMigration,
  verifyProjectMemory,
} from '../../lib/project/project-memory-migration.js';
import { applyProjectMove, planProjectMove } from '../../lib/project/project-move.js';
import {
  createProjectProjection,
  projectProjectionStatus,
  removeProjectProjection,
} from '../../lib/project/project-projection.js';
import type { Io, Runtime } from '../../types.js';

function print(io: Io, json: boolean, value: unknown, text: string): void {
  io.log(json ? JSON.stringify(value) : text);
}

export function projectStoreInitCommand(runtime: Runtime, json: boolean, io: Io): void {
  const result = initializeCentralStore(runtime);
  print(io, json, result, `Project Memory store ${result.action}: ${result.storeRoot}`);
}

export function projectMigrateCommand(
  runtime: Runtime,
  {
    path,
    proposal,
    rollback,
    yes = false,
    json = false,
  }: { path: string; proposal?: string; rollback?: string; yes?: boolean; json?: boolean },
  io: Io,
): void {
  if (rollback) {
    if (!yes || proposal) throw new Error('Migration rollback requires only --rollback <id> --yes');
    const result = rollbackProjectMemoryMigration(runtime, path, rollback);
    print(io, json, result, `Rolled back migration: ${rollback}`);
    return;
  }
  if (proposal || yes) {
    if (!proposal || !yes)
      throw new Error('Migration apply requires both --proposal <id> and --yes');
    const result = applyProjectMemoryMigration(runtime, path, proposal);
    print(io, json, result, `Migrated project Memory: ${proposal}`);
    return;
  }
  const result = planProjectMemoryMigration(runtime, path);
  print(io, json, result, `Migration proposal: ${result.proposalId}`);
}

export function projectMoveCommand(
  runtime: Runtime,
  {
    from,
    to,
    proposal,
    yes = false,
    json = false,
  }: { from: string; to: string; proposal?: string; yes?: boolean; json?: boolean },
  io: Io,
): void {
  if (proposal || yes) {
    if (!proposal || !yes) throw new Error('Project move requires both --proposal <id> and --yes');
    const result = applyProjectMove(runtime, from, to, proposal);
    print(io, json, result, `Moved project: ${from} -> ${to}`);
    return;
  }
  const result = planProjectMove(runtime, from, to);
  print(io, json, result, `Project move proposal: ${result.proposalId}`);
}

export function projectProjectionCommand(
  runtime: Runtime,
  {
    action,
    project,
    yes = false,
    json = false,
  }: { action: 'create' | 'remove' | 'status'; project: string; yes?: boolean; json?: boolean },
  io: Io,
): void {
  if (action === 'status') {
    const result = projectProjectionStatus(runtime, project);
    print(io, json, result, `Projection valid: ${result.valid}`);
    return;
  }
  if (!yes) throw new Error(`Projection ${action} requires explicit --yes`);
  const result =
    action === 'create'
      ? createProjectProjection(runtime, project)
      : removeProjectProjection(runtime, project);
  print(io, json, result, `Projection ${result.action}`);
}

export function projectVerifyCommand(
  runtime: Runtime,
  { path, json = false }: { path: string; json?: boolean },
  io: Io,
): void {
  const result = verifyProjectMemory(runtime, path);
  print(io, json, result, `Valid ${result.rootKind} Memory: ${result.memoryRoot}`);
}
