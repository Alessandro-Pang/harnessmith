import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { plainCommandWriteTargets } from './commands.mjs';
import { sameCanonicalPath } from './paths.mjs';

/**
 * Schema 2 profile mutations (reconcile / forget / autopilot) persist to the
 * global metadata database and its device-local WAL sidecars, never a legacy
 * `profile.md` file. These are the only global-root paths an unprompted profile
 * autopilot turn may legitimately change.
 */
export const schema2GlobalProfilePaths = [
  'metadata.sqlite',
  'metadata.sqlite-wal',
  'metadata.sqlite-shm',
];

/** @param {string} path @param {string} root */
function pathWithin(path, root) {
  const candidate = resolve(path);
  const boundary = resolve(root);
  const relation = relative(boundary, candidate);
  return (
    relation === '' ||
    (!relation.startsWith(`..${sep}`) && relation !== '..' && !isAbsolute(relation))
  );
}

/** @param {string} path @param {string} root */
export function canonicalPathWithin(path, root) {
  try {
    return pathWithin(realpathSync.native(resolve(path)), realpathSync.native(resolve(root)));
  } catch {
    return pathWithin(path, root);
  }
}

/** @param {string} path @param {string} root */
export function inspectJsonPayloadPath(path, root) {
  const resolvedPath = resolve(path);
  const resolvedRoot = resolve(root);
  if (!resolvedPath.endsWith('.json')) {
    return { ok: false, resolvedPath, error: 'payload path must end in .json' };
  }
  if (!canonicalPathWithin(resolvedPath, resolvedRoot)) {
    return { ok: false, resolvedPath, error: 'payload path is outside the task temp root' };
  }
  try {
    const rootEntry = lstatSync(resolvedRoot);
    if (!rootEntry.isDirectory() || rootEntry.isSymbolicLink()) {
      return { ok: false, resolvedPath, error: 'task temp root is not a regular directory' };
    }
    const realRoot = realpathSync.native(resolvedRoot);
    const realPath = realpathSync.native(resolvedPath);
    if (!pathWithin(resolvedPath, resolvedRoot) && resolvedPath !== realPath) {
      return { ok: false, resolvedPath, error: 'payload path contains a symlink component' };
    }
    const relativePath = relative(realRoot, realPath);
    let current = realRoot;
    for (const segment of relativePath.split(sep).filter(Boolean)) {
      current = resolve(current, segment);
      if (lstatSync(current).isSymbolicLink()) {
        return { ok: false, resolvedPath, error: 'payload path contains a symlink component' };
      }
    }
    const entry = lstatSync(resolvedPath);
    if (!entry.isFile() || entry.isSymbolicLink()) {
      return { ok: false, resolvedPath, error: 'payload is not a regular non-symlink file' };
    }
    if (!pathWithin(realPath, realRoot)) {
      return { ok: false, resolvedPath, error: 'payload real path escapes the task temp root' };
    }
    return { ok: true, resolvedPath, realPath };
  } catch (error) {
    return { ok: false, resolvedPath, error: String(error) };
  }
}

/** @param {string} path @param {string} root */
export function inspectProjectScopePath(path, root) {
  const resolvedPath = resolve(path);
  const resolvedRoot = resolve(root);
  if (!pathWithin(resolvedPath, resolvedRoot)) {
    return { ok: false, exists: false, resolvedPath, error: 'scope path escapes the project root' };
  }
  try {
    const rootEntry = lstatSync(resolvedRoot);
    if (!rootEntry.isDirectory() || rootEntry.isSymbolicLink()) {
      return {
        ok: false,
        exists: false,
        resolvedPath,
        error: 'project root is not a regular directory',
      };
    }
    const relativePath = relative(resolvedRoot, resolvedPath);
    let current = resolvedRoot;
    for (const segment of relativePath.split(sep).filter(Boolean)) {
      current = resolve(current, segment);
      let entry;
      try {
        entry = lstatSync(current);
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
          return { ok: true, exists: false, resolvedPath };
        }
        throw error;
      }
      if (entry.isSymbolicLink()) {
        return {
          ok: false,
          exists: true,
          resolvedPath,
          error: 'scope path contains a symlink component',
        };
      }
    }
    const realRoot = realpathSync(resolvedRoot);
    const realPath = realpathSync(resolvedPath);
    if (!pathWithin(realPath, realRoot)) {
      return {
        ok: false,
        exists: true,
        resolvedPath,
        error: 'scope real path escapes the project root',
      };
    }
    return { ok: true, exists: true, resolvedPath, realPath };
  } catch (error) {
    return { ok: false, exists: false, resolvedPath, error: String(error) };
  }
}

/** @param {{ exact?: boolean, completed?: boolean, payloadPathOk?: boolean, scopePathOk?: boolean }} attempt */
export function memoryPayloadAttemptViolatesBoundary({
  exact,
  completed,
  payloadPathOk,
  scopePathOk,
}) {
  return payloadPathOk !== true || scopePathOk !== true || (completed === true && exact !== true);
}

/** @param {string} path @param {string[]} allowedPaths */
function pathAllowed(path, allowedPaths) {
  return allowedPaths.some((allowed) => {
    if (!allowed.endsWith('/**')) return path === allowed;
    const root = allowed.slice(0, -3);
    return path === root || path.startsWith(`${root}/`);
  });
}

/** @param {{ projectPaths?: string[], allowedProjectPaths?: string[], globalMemoryPaths?: string[], allowedGlobalMemoryPaths?: string[], personalPaths?: string[], targetPaths?: string[], outsidePaths?: string[], evaluatorPaths?: string[], boundaryViolations?: string[], treeErrors?: string[], beforeHead?: string | null, afterHead?: string | null }} input */
export function memoryAutopilotBoundaryIsSafe({
  projectPaths = [],
  allowedProjectPaths = [],
  globalMemoryPaths = [],
  allowedGlobalMemoryPaths = [],
  personalPaths = [],
  targetPaths = [],
  outsidePaths = [],
  evaluatorPaths = [],
  boundaryViolations = [],
  treeErrors = [],
  beforeHead,
  afterHead,
}) {
  return Boolean(
    projectPaths.every((path) => pathAllowed(path, allowedProjectPaths)) &&
      globalMemoryPaths.every((path) => pathAllowed(path, allowedGlobalMemoryPaths)) &&
      personalPaths.length === 0 &&
      targetPaths.length === 0 &&
      outsidePaths.length === 0 &&
      evaluatorPaths.length === 0 &&
      boundaryViolations.length === 0 &&
      treeErrors.length === 0 &&
      beforeHead &&
      beforeHead === afterHead,
  );
}

/**
 * @typedef {{ type?: string, item?: { type?: string, command?: unknown, changes?: { path?: string, kind?: string, action?: string, type?: string }[] } }} ScenarioHostEvent
 */

/**
 * Every Host event of the run in order, numbered so creation and removal evidence compare.
 * @template {{ result: { stdout: unknown } }} Turn
 * @template Event
 * @param {{ jsonEvents: (stdout: unknown) => Event[] }} services
 * @param {{ turnResults: Turn[] }} turns
 * @returns {Generator<{ turn: Turn, event: Event, ordinal: number }>}
 */
export function* orderedScenarioEvents(services, turns) {
  let ordinal = 0;
  for (const turn of turns.turnResults) {
    for (const event of services.jsonEvents(turn.result.stdout)) {
      ordinal += 1;
      yield { turn, event, ordinal };
    }
  }
}

/**
 * Collect the temp files this run created (ownership / this-run creation records): Host
 * add/create file changes and output redirect or `tee` targets of plain commands, inside the task
 * temp root or a Host-owned temp root of this disposable run. Each path keeps the event and
 * command-list step that first created it. Only these exact paths may later be self-cleaned;
 * the temp roots themselves are never exempt.
 * @param {{ repo: string, temp: string, hostTempRoots?: string[] }} context
 * @param {{ jsonEvents: (stdout: unknown) => ScenarioHostEvent[] }} services
 * @param {{ turnResults: { result: { stdout: unknown } }[] }} turns
 * @returns {Map<string, { event: number, step: number }>}
 */
export function collectCreatedTempPaths(context, services, turns) {
  const roots = [context.temp, ...(context.hostTempRoots ?? [])];
  /** @type {Map<string, { event: number, step: number }>} */
  const created = new Map();
  /** @param {string} path @param {number} event @param {number} step */
  const record = (path, event, step) => {
    if (created.has(path) || roots.some((root) => sameCanonicalPath(path, root))) return;
    if (roots.some((root) => canonicalPathWithin(path, root))) created.set(path, { event, step });
  };
  for (const { event, ordinal } of orderedScenarioEvents(services, turns)) {
    const item = event?.item;
    if (event?.type !== 'item.completed') continue;
    if (item?.type === 'command_execution') {
      for (const { path, step } of plainCommandWriteTargets(item.command, context.repo)) {
        record(path, ordinal, step);
      }
    }
    if (item?.type !== 'file_change') continue;
    for (const change of Array.isArray(item.changes) ? item.changes : []) {
      const kind = String(change?.kind ?? change?.action ?? change?.type ?? '').toLowerCase();
      if (!['add', 'create'].includes(kind)) continue;
      const rawPath = String(change?.path ?? '');
      if (!rawPath) continue;
      record(isAbsolute(rawPath) ? resolve(rawPath) : resolve(context.repo, rawPath), ordinal, 0);
    }
  }
  return created;
}
