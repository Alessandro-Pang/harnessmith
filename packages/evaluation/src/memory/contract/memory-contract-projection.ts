/**
 * Pure parsing of the canonical schema-2 DB row projections carried in the semantic
 * state map. This is a function of the persisted content maps only, so the independent
 * scorer recomputes identical projections from saved evidence. It never opens a DB or
 * imports the runtime producer helpers.
 */
import type {
  BodyObservation,
  CaptureEventRow,
  CoreRow,
  DeletionControlRow,
  DocumentRow,
  HandoffClaimRow,
  LinkRow,
  MemoryStoreProjection,
  ProfileRow,
  SettingRow,
  SourceRow,
  StorageOperationRow,
} from '../state/memory-db-reader.js';
import { durableStateFiles } from '../state/memory-db-reader.js';

function parseRows<T>(files: Readonly<Record<string, string>>, key: string): T[] {
  const raw = files[key];
  if (typeof raw !== 'string' || raw.length === 0) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

function parseBodies(files: Readonly<Record<string, string>>): Record<string, BodyObservation> {
  const raw = files['__db__/bodies.json'];
  if (typeof raw !== 'string' || raw.length === 0) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, BodyObservation>)
      : {};
  } catch {
    return {};
  }
}

/** Reconstruct a store projection from one scope's semantic content map. */
export function parseProjection(files: Readonly<Record<string, string>>): MemoryStoreProjection {
  const documents = parseRows<DocumentRow>(files, '__db__/memory_documents.json');
  const profile = parseRows<ProfileRow>(files, '__db__/profile_entries.json');
  const present =
    documents.length > 0 ||
    profile.length > 0 ||
    typeof files['__db__/memory_documents.json'] === 'string';
  return {
    present,
    documents,
    sources: parseRows<SourceRow>(files, '__db__/memory_sources.json'),
    links: parseRows<LinkRow>(files, '__db__/memory_links.json'),
    profile,
    core: parseRows<CoreRow>(files, '__db__/core_entries.json'),
    captureEvents: parseRows<CaptureEventRow>(files, '__db__/capture_events.json'),
    settings: parseRows<SettingRow>(files, '__db__/storage_settings.json'),
    handoffClaims: parseRows<HandoffClaimRow>(files, '__db__/handoff_claims.json'),
    deletionControls: parseRows<DeletionControlRow>(files, '__db__/deletion_controls.json'),
    storageOperations: parseRows<StorageOperationRow>(files, '__db__/storage_operations.json'),
    bodies: parseBodies(files),
    layoutSymlinks: parseRows<string>(files, '__layout__/symlinks.json').filter(
      (value) => typeof value === 'string',
    ),
  };
}

/** Durable identity→digest map for one scope, used for no-write/idempotent/report checks. */
export function durableFiles(
  files: Readonly<Record<string, string>>,
  prefix: string,
): Record<string, string> {
  return durableStateFiles(parseProjection(files), prefix);
}

export function documentById(
  projection: MemoryStoreProjection,
  memoryId: string,
): DocumentRow | undefined {
  return projection.documents.find((row) => row.memory_id === memoryId);
}

export function profileByKey(
  projection: MemoryStoreProjection,
  key: string,
): ProfileRow | undefined {
  return projection.profile.find((row) => row.key === key);
}

export function settingValue(projection: MemoryStoreProjection, key: string): string | undefined {
  return projection.settings.find((row) => row.key === key)?.value;
}

export function sourcesFor(projection: MemoryStoreProjection, memoryId: string): SourceRow[] {
  return projection.sources.filter((row) => row.memory_id === memoryId);
}

export function bodyFor(
  projection: MemoryStoreProjection,
  row: DocumentRow,
): BodyObservation | undefined {
  return projection.bodies[row.body_path];
}

/** A body is present and its schema-2 identity matches the DB row. */
export function bodyIdentityValid(projection: MemoryStoreProjection, row: DocumentRow): boolean {
  const body = bodyFor(projection, row);
  return (
    body !== undefined &&
    body.present === true &&
    body.memoryId === row.memory_id &&
    body.schemaVersion === 2 &&
    typeof body.sha256 === 'string'
  );
}
