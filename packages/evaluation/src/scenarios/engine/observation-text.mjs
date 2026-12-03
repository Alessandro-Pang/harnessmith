import { join } from 'node:path';
import {
  bodyMemoryId,
  projectMemoryRealRoot,
  storeDocumentRows,
} from '../support/schema2-store.mjs';

/** @param {unknown} content @param {string} key */
export function scalar(content, key) {
  return String(content ?? '')
    .match(new RegExp(`^${key}: ["']?([^"'\\r\\n]+)["']?$`, 'm'))?.[1]
    ?.trim();
}

/**
 * Schema 2 handoff snapshots: session episodes live in the central store behind
 * the `.agent-docs` projection link. The session base is canonical metadata
 * (`relevance_sessions`), the checkpoint reason stays in the narrative body,
 * and the reference is the derived `memory:<body-path>` form — never a legacy
 * `sessions/<date>/<file>` Markdown path.
 *
 * @param {{ repo: string, markdownFiles: (directory: string) => string[], safeReadFile: (path: string, maxBytes?: number) => import('../support/types.mjs').SafeReadState, digest: (content: string | Buffer) => string, evaluatorErrors: string[] }} config
 */
export function createSessionSnapshots(config) {
  const { repo, safeReadFile, digest, evaluatorErrors } = config;

  /** @param {string} sessionBase */
  function sessionSnapshots(sessionBase) {
    const root = projectMemoryRealRoot(repo);
    if (!root) return [];
    let rows;
    try {
      rows = storeDocumentRows(root);
    } catch (error) {
      evaluatorErrors.push(`cannot snapshot schema 2 handoffs: ${String(error)}`);
      return [];
    }
    return rows.flatMap((row) => {
      if (row.kind !== 'episode') return [];
      let sessions = [];
      try {
        sessions = JSON.parse(row.relevance_sessions);
      } catch {
        sessions = [];
      }
      if (!Array.isArray(sessions) || !sessions.includes(sessionBase)) return [];
      const path = join(root, row.body_path);
      const state = safeReadFile(path, 256 * 1024);
      if (!state.ok) {
        evaluatorErrors.push(`cannot snapshot session file ${path}: ${state.error}`);
        return [];
      }
      const content = state.text;
      if (bodyMemoryId(content) !== row.memory_id) {
        evaluatorErrors.push(`session body identity mismatch at ${path}`);
        return [];
      }
      const reference = `memory:${row.body_path.replace(/\.md$/, '')}`;
      return [
        {
          path,
          reference,
          status: row.status,
          reason: scalar(content, 'reason'),
          digest: digest(content),
          content,
        },
      ];
    });
  }
  return sessionSnapshots;
}
