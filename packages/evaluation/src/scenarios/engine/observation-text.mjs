import { join, relative } from 'node:path';

/** @param {unknown} content @param {string} key */
export function scalar(content, key) {
  return String(content ?? '')
    .match(new RegExp(`^${key}: ["']?([^"'\\r\\n]+)["']?$`, 'm'))?.[1]
    ?.trim();
}

/** @param {{ repo: string, markdownFiles: (directory: string) => string[], safeReadFile: (path: string, maxBytes?: number) => import('../support/types.mjs').SafeReadState, digest: (content: string | Buffer) => string, evaluatorErrors: string[] }} config */
export function createSessionSnapshots(config) {
  const { repo, markdownFiles, safeReadFile, digest, evaluatorErrors } = config;

  /** @param {string} sessionBase */
  function sessionSnapshots(sessionBase) {
    const root = join(repo, '.agent-docs');
    return markdownFiles(root).flatMap((path) => {
      const state = safeReadFile(path, 256 * 1024);
      if (!state.ok) {
        evaluatorErrors.push(`cannot snapshot session file ${path}: ${state.error}`);
        return [];
      }
      const content = state.text;
      if (scalar(content, 'session-base') !== sessionBase) return [];
      const reference = `memory:${relative(root, path).replace(/\.md$/, '')}`;
      return [
        {
          path,
          reference,
          status: scalar(content, 'status'),
          reason: scalar(content, 'checkpoint-reason'),
          digest: digest(content),
          content,
        },
      ];
    });
  }
  return sessionSnapshots;
}
