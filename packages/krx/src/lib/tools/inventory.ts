import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { parse, stringify } from 'yaml';
import inventorySchema from '../../../../../template/skills/krx-harness/assets/schemas/tool-inventory.schema.json' with {
  type: 'json',
};
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Runtime } from '../../types.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { withExclusiveDirectoryLock } from '../filesystem/locking/exclusive-lock.js';
import { withUserDataCoordinationLocks } from '../filesystem/locking/user-data-lock.js';
import { assertMatchesSchema, compileJsonSchema } from '../schema/assert-json-schema.js';
import { assertNoHighConfidenceSecretInValue } from '../security/secret-hygiene.js';
import type { ToolContext, ToolInventory, ToolInventoryRecord } from './model.js';

const validateInventory = compileJsonSchema(inventorySchema);

function toolInventoryPaths(runtime: Runtime): { root: string; inventory: string } {
  const root = join(runtime.stateRoot, 'tools');
  return { root, inventory: join(root, 'inventory.yaml') };
}

function validateInventoryValue(value: unknown): ToolInventory {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const { schemaVersion } = value as { schemaVersion?: unknown };
    if (schemaVersion !== 1) throw new Error('Tool inventory schemaVersion must be 1');
  }
  assertMatchesSchema('Tool inventory', validateInventory, value);
  const inventory = value as ToolInventory;
  assertNoHighConfidenceSecretInValue(inventory, 'Tool inventory');
  const identities = new Set<string>();
  for (const record of inventory.records) {
    if (record.scope === 'project' && !record.projectId)
      throw new Error('Tool inventory project record requires projectId');
    if (record.scope === 'host' && (!record.projectId || !record.host))
      throw new Error('Tool inventory host record requires projectId and host');
    const identity = `${record.id}\0${record.scopeKey}`;
    if (identities.has(identity))
      throw new Error(`Tool inventory has duplicate record: ${record.id}`);
    identities.add(identity);
  }
  return inventory;
}

export function readToolInventory(runtime: Runtime): ToolInventory {
  const path = toolInventoryPaths(runtime).inventory;
  if (!existsSync(path)) return { schemaVersion: 1, records: [] };
  const value = parse(
    readBoundedRegularFile(path, { maxBytes: 256 * 1024, subject: 'Tool inventory' }).content,
  ) as unknown;
  return validateInventoryValue(value);
}

function mergeObservations(
  inventory: ToolInventory,
  observations: ToolInventoryRecord[],
): { next: ToolInventory; changes: Array<Record<string, string>> } {
  const records = new Map(
    inventory.records.map((entry) => [`${entry.id}\0${entry.scopeKey}`, entry]),
  );
  const changes: Array<Record<string, string>> = [];
  for (const observation of observations) {
    if (observation.status === 'unknown') continue;
    const key = `${observation.id}\0${observation.scopeKey}`;
    const existing = records.get(key);
    const nextRecord =
      existing?.status === 'verified' && observation.status === 'detected'
        ? { ...observation, status: 'verified' as const }
        : observation;
    if (existing) {
      if (existing.status !== nextRecord.status)
        changes.push({
          id: observation.id,
          scopeKey: observation.scopeKey,
          from: existing.status,
          to: nextRecord.status,
        });
      records.set(key, {
        ...nextRecord,
        capabilities: [...new Set([...existing.capabilities, ...observation.capabilities])].sort(),
      });
    } else {
      records.set(key, nextRecord);
      changes.push({
        id: observation.id,
        scopeKey: observation.scopeKey,
        from: 'absent',
        to: nextRecord.status,
      });
    }
  }
  return {
    next: {
      schemaVersion: 1,
      records: [...records.values()].sort((left, right) =>
        `${left.id}\0${left.scopeKey}`.localeCompare(`${right.id}\0${right.scopeKey}`),
      ),
    },
    changes,
  };
}

export interface ToolInventoryUpdate {
  action: 'proposal' | 'applied';
  changes: Array<Record<string, string>>;
  inventory: ToolInventory;
}

export function updateToolInventory(
  runtime: Runtime,
  observations: ToolInventoryRecord[],
  apply: boolean,
): ToolInventoryUpdate {
  if (!apply) {
    const current = readToolInventory(runtime);
    const result = mergeObservations(current, observations);
    return { action: 'proposal', inventory: result.next, changes: result.changes };
  }
  assertRuntimeCanMutate(runtime);
  const paths = toolInventoryPaths(runtime);
  assertSafePath(runtime.stateRoot, paths.inventory);
  return withUserDataCoordinationLocks([paths.root], [], () =>
    withExclusiveDirectoryLock(paths.root, 'Tool inventory', () => {
      const current = readToolInventory(runtime);
      const result = mergeObservations(current, observations);
      validateInventoryValue(result.next);
      atomicWrite(paths.inventory, stringify(result.next, { lineWidth: 100 }), 0o600);
      return { action: 'applied', inventory: result.next, changes: result.changes };
    }),
  );
}

function sameExecution(record: ToolInventoryRecord, context: ToolContext): boolean {
  return record.executionId === context.executionId && record.os === context.os;
}

export function recordsForContext(
  inventory: ToolInventory,
  context: ToolContext,
): ToolInventoryRecord[] {
  return inventory.records.filter((record) => {
    if (!sameExecution(record, context)) return false;
    if (record.scope === 'machine') return record.scopeKey === context.executionId;
    if (record.scope === 'project') return record.projectId === context.projectId;
    return (
      context.host !== undefined &&
      record.host === context.host &&
      record.projectId === context.projectId
    );
  });
}
