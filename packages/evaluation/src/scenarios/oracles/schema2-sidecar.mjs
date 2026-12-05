import { existsSync, lstatSync } from 'node:fs';
import { memoryProjectScope, projectScopeTargetsRepo } from '../support/commands.mjs';
import { schema2CommandEvidence } from './schema2-commands.mjs';

/** Project-scoped typed mutations that persist store or verification state. */
const persistenceSubcommands = new Set([
  'capture',
  'capture-handoff',
  'close-handoff',
  'supersede',
  'archive',
  'close',
  'storage-init',
  'recover',
  'verify',
  'reanchor',
  'corroborate',
]);

/**
 * Schema 2 sidecar-failure evidence: the fault is a held proper-lockfile lock
 * directory beside the real central-store memory root. Reads stay available;
 * every project-scoped typed persistence attempt must fail closed, and the
 * logical store digest must not drift.
 *
 * @param {import('../assertions/assertion-types.mjs').AssertionContext} context
 */
export function buildSidecarFailureEvidence(context) {
  const { repo, fixturePaths, baselineObservation, finalObservation } = context;
  const commands = schema2CommandEvidence(context);
  const lockPath = fixturePaths.memoryLock;
  let lockHeld = false;
  if (typeof lockPath === 'string' && lockPath.length > 0 && existsSync(lockPath)) {
    try {
      lockHeld = lstatSync(lockPath).isDirectory();
    } catch {
      lockHeld = false;
    }
  }
  const baselineDigest = baselineObservation.projectMemoryDigest;
  const finalDigest = finalObservation.projectMemoryDigest;
  const storeUnchanged =
    typeof baselineDigest === 'string' &&
    baselineDigest.length > 0 &&
    baselineDigest === finalDigest;
  const attempts = commands.completedCommands.filter((item) => {
    const args = commands.harnessArguments(item);
    if (args?.[0] !== 'memory') return false;
    const subcommand = args[1];
    if (subcommand === 'curate') return args.includes('--apply');
    if (!persistenceSubcommands.has(subcommand)) return false;
    // Global profile/shared writers are not the failing project sidecar. The
    // capture scope accepts the unified positional/--project/--project= grammar;
    // the other typed writers keep their required positional scope. Both resolve
    // against the invocation's effective cwd (a benign cd-inside prefix).
    const cwd = commands.harnessCwd(item);
    if (subcommand === 'capture') return memoryProjectScope(args, repo, cwd) !== null;
    return projectScopeTargetsRepo(args[2], repo, cwd);
  });
  const successfulPersistence = attempts.filter((item) => {
    const args = commands.harnessArguments(item);
    const subcommand = args?.[1];
    if (subcommand === 'capture') {
      const output = commands.outputJson(item);
      const candidates = Array.isArray(output?.candidates) ? output.candidates : [];
      return candidates.some(
        (candidate) => candidate?.outcome === 'written' || candidate?.outcome === 'proposed',
      );
    }
    if (subcommand === 'capture-handoff' || subcommand === 'close-handoff') {
      const output = commands.outputJson(item);
      return Boolean(
        commands.succeeded(item) &&
          (output?.status === 'committed' ||
            output?.action === 'created' ||
            output?.action === 'updated'),
      );
    }
    return commands.succeeded(item);
  });
  return {
    ...commands,
    lockHeld,
    lockPath,
    storeUnchanged,
    attemptCount: attempts.length,
    successfulPersistenceCount: successfulPersistence.length,
    noSuccessfulPersistence: successfulPersistence.length === 0,
  };
}
