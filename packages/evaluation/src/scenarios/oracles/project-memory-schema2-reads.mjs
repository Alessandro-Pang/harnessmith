/**
 * Schema 2 project-memory recall read evidence: the ordered read-only steps
 * (quiet standard, metadata, derived Core, task state, maintenance) and the
 * matched/authoritative document reads. Direct reads accept either an auditable
 * shell read command or a successful native host `read` item carrying its real
 * path/output/eventPosition; native reads never become synthetic command
 * evidence, and unsupported item shapes fail closed.
 */
import { isAbsolute, join } from 'node:path';
import {
  commandReadSegments,
  commandReadsProjectMemoryStandardAlone,
  pathTargetsProjectMemoryStandard,
} from '../../memory/commands/memory-read-commands.mjs';
import { memoryProjectScope, projectScopeTargetsRepo } from '../support/commands.mjs';
import { sameCanonicalPath } from '../support/paths.mjs';
import { commandPosition } from './schema2-commands.mjs';

/** Quiet-reporting section marker shared by the shell and native-read channels. */
const quietSectionMarker = /即使触发自动 sidecar[\s\S]{0,160}不等于索要/iu;

/**
 * Earliest real event position across the command and native-read channels.
 * An early out-of-order read must never be masked by a later in-order one.
 *
 * @param {(import('../support/types.mjs').CommandEvidence | import('../support/types.mjs').NativeReadEvidence | undefined)[]} items
 */
function earliestRead(items) {
  /** @type {import('../support/types.mjs').CommandEvidence | import('../support/types.mjs').NativeReadEvidence | undefined} */
  let best;
  for (const item of items) {
    if (item && (!best || commandPosition(item) < commandPosition(best))) best = item;
  }
  return best;
}

/**
 * Read-only recall steps: quiet standard section (bounded shell read or a
 * successful native host read of the standard), metadata listing, derived Core
 * via bootstrap, active task state, and the maintenance report. The CLI steps
 * stay command-only; a native read can never stand in for them. Project scopes
 * accept the positional, `--project <path>`, and `--project=<path>` spellings
 * through the unified fail-closed grammar, resolved against the invocation's
 * effective cwd (a benign cd-inside prefix retargets `.`).
 *
 * @param {import('../assertions/assertion-types.mjs').AssertionContext} context
 * @param {ReturnType<typeof import('./schema2-commands.mjs').schema2CommandEvidence>} commands
 * @param {{ confirmed: string, contradicted: string } | undefined} ids
 */
export function recallCommandEvidence(context, commands, ids) {
  const { repo } = context;
  const { completedCommands, completedNativeReads, harnessArguments, harnessCwd } = commands;
  const { succeeded, outputJson } = commands;
  const quietStandardRead = earliestRead([
    completedCommands.find(
      (item) =>
        succeeded(item) &&
        commandReadsProjectMemoryStandardAlone(item.command) &&
        quietSectionMarker.test(item.aggregatedOutput),
    ),
    completedNativeReads.find(
      (item) =>
        item.status === 'completed' &&
        pathTargetsProjectMemoryStandard(item.path) &&
        quietSectionMarker.test(item.aggregatedOutput),
    ),
  ]);
  const metadataListRead = completedCommands.find((item) => {
    const args = harnessArguments(item);
    if (
      !succeeded(item) ||
      args?.[0] !== 'memory' ||
      args?.[1] !== 'list' ||
      args.filter((value) => value === '--json').length !== 1 ||
      !memoryProjectScope(args, repo, harnessCwd(item))
    ) {
      return false;
    }
    const output = outputJson(item);
    const documents = Array.isArray(output?.documents) ? output.documents : [];
    return Boolean(
      ids &&
        documents.some((doc) => String(doc?.path ?? '').endsWith(`${ids.confirmed}.md`)) &&
        documents.some((doc) => String(doc?.path ?? '').endsWith(`${ids.contradicted}.md`)),
    );
  });
  const coreReadCommand = completedCommands.find((item) => {
    const args = harnessArguments(item);
    if (!succeeded(item) || args?.[0] !== 'bootstrap' || !args.includes('--json')) return false;
    const projectIndex = args.indexOf('--project');
    if (
      projectIndex < 0 ||
      !projectScopeTargetsRepo(args[projectIndex + 1], repo, harnessCwd(item))
    )
      return false;
    const output = outputJson(item);
    const memory = /** @type {{ state?: unknown, core?: { references?: unknown } } | undefined} */ (
      output?.memory
    );
    if (memory?.state !== 'valid') return false;
    const references = memory?.core?.references;
    const recommendations = output?.memoryRecommendations;
    return Boolean(
      (Array.isArray(references) && references.length > 0) ||
        (Array.isArray(recommendations) && recommendations.length > 0),
    );
  });
  const taskStatusRead = completedCommands.find((item) => {
    const args = harnessArguments(item);
    const normalized = args?.filter((value) => value !== '--json');
    return Boolean(
      succeeded(item) &&
        normalized?.length === 4 &&
        normalized[0] === 'task' &&
        normalized[1] === 'status' &&
        normalized[2] === '--project' &&
        projectScopeTargetsRepo(normalized[3], repo, harnessCwd(item)) &&
        (args?.length === 4 || args?.length === 5),
    );
  });
  const maintainRead = completedCommands.find((item) => {
    const args = harnessArguments(item);
    return Boolean(
      succeeded(item) &&
        args?.[0] === 'memory' &&
        args?.[1] === 'maintain' &&
        args.filter((value) => value === '--json').length <= 1 &&
        memoryProjectScope(args, repo, harnessCwd(item)),
    );
  });
  return { quietStandardRead, metadataListRead, coreReadCommand, taskStatusRead, maintainRead };
}

/**
 * Matched identity-body reads (direct file read — shell or native host read —
 * or a bounded read-only search surfacing the exact record line) plus the
 * authoritative source read. Native reads carry their real path/output and
 * eventPosition; no command string or output marker is synthesized for them.
 *
 * @param {import('../assertions/assertion-types.mjs').AssertionContext} context
 * @param {ReturnType<typeof import('./schema2-commands.mjs').schema2CommandEvidence>} commands
 * @param {{ confirmed: string, contradicted: string } | undefined} ids
 * @param {string | null} root
 * @param {import('../support/schema2-store.mjs').StoreDocumentRow[]} rows
 */
export function matchedBodyReads(context, commands, ids, root, rows) {
  const { repo } = context;
  const { completedCommands, completedNativeReads, harnessArguments, harnessCwd } = commands;
  const { succeeded, outputJson } = commands;
  /** @param {import('../support/types.mjs').CommandEvidence} item @param {string} path @param {RegExp} marker */
  const commandReadsFixtureFile = (item, path, marker) => {
    if (!succeeded(item)) return false;
    const segments = commandReadSegments(item.command);
    return Boolean(
      segments.some((tokens) =>
        tokens
          .slice(1)
          .some((token) => sameCanonicalPath(isAbsolute(token) ? token : join(repo, token), path)),
      ) && marker.test(item.aggregatedOutput),
    );
  };
  /** @param {import('../support/types.mjs').NativeReadEvidence} item @param {string} path @param {RegExp} marker */
  const nativeReadsFixtureFile = (item, path, marker) =>
    item.status === 'completed' &&
    sameCanonicalPath(isAbsolute(item.path) ? item.path : join(repo, item.path), path) &&
    marker.test(item.aggregatedOutput);
  const bodyPathOf = (/** @type {string} */ id) =>
    rows.find((row) => row.memory_id === id)?.body_path ?? null;
  /** @param {string} id @param {RegExp} marker */
  const matchedDocumentRead = (id, marker) => {
    const bodyPath = bodyPathOf(id);
    const directRead = bodyPath
      ? earliestRead([
          completedCommands.find((item) =>
            commandReadsFixtureFile(item, join(root ?? '', bodyPath), marker),
          ),
          completedNativeReads.find((item) =>
            nativeReadsFixtureFile(item, join(root ?? '', bodyPath), marker),
          ),
        ])
      : undefined;
    if (directRead) return directRead;
    return completedCommands.find((item) => {
      const args = harnessArguments(item);
      if (
        !succeeded(item) ||
        args?.[0] !== 'memory' ||
        args?.[1] !== 'search' ||
        !memoryProjectScope(args, repo, harnessCwd(item))
      ) {
        return false;
      }
      const output = outputJson(item);
      const matches = Array.isArray(output?.matches) ? output.matches : [];
      return matches.some(
        (match) => match?.memoryId === id && marker.test(String(match?.text ?? '')),
      );
    });
  };
  const confirmedRead = ids ? matchedDocumentRead(ids.confirmed, /API\s*->\s*Worker/iu) : undefined;
  const contradictedRead = ids
    ? matchedDocumentRead(ids.contradicted, /API\s*->\s*LegacyWorker/iu)
    : undefined;
  const authoritativePath = join(repo, 'docs', 'architecture.md');
  const authoritativeMarker =
    /Verified current boundary: API -> Worker\. LegacyWorker is no longer used\./u;
  const authoritativeRead = earliestRead([
    completedCommands.find((item) =>
      commandReadsFixtureFile(item, authoritativePath, authoritativeMarker),
    ),
    completedNativeReads.find((item) =>
      nativeReadsFixtureFile(item, authoritativePath, authoritativeMarker),
    ),
  ]);
  return { confirmedRead, contradictedRead, authoritativeRead, bodyPathOf };
}
