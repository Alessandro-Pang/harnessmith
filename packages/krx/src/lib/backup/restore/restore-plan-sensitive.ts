import { join } from 'node:path';
import { parseFrontmatter } from '../../contract/frontmatter.js';
import {
  type BackupResourceContent,
  backupArchiveYearMonth,
  isArchivedSensitiveHistoryPath,
} from '../bundle/backup-contract.js';

function sensitiveArchivePath(path: string): string {
  if (isArchivedSensitiveHistoryPath(path)) return path;
  const [first, second, third] = path.split('/');
  const date =
    first && second && third && /^\d{4}$/.test(second) && /^\d{2}$/.test(third)
      ? { year: second, month: third }
      : backupArchiveYearMonth('');
  return `_archive/${date.year}/${date.month}/imports/${path}`;
}

/**
 * Replace handoffs keep their canonical archived layout
 * (`_archive/<year>/<month>/sessions/<session date>/<session-id>.md`) so the
 * typed handoff rules still validate after a sensitive-history restore.
 */
export function sensitiveTargetPath(source: BackupResourceContent, memoryRoot: string): string {
  const metadata = parseFrontmatter(source.content);
  const session = /^sessions\/(\d{4})\/(\d{2})\/(\d{2})\/([^/]+)\.md$/.exec(source.path);
  const sessionId = metadata.get('session-id');
  const [, sessionYear, sessionMonth, sessionDay, sessionName] = session ?? [];
  if (
    metadata.get('type') === 'session-handoff' &&
    metadata.get('snapshot-mode') === 'replace' &&
    sessionYear &&
    sessionMonth &&
    sessionDay &&
    sessionName &&
    typeof sessionId === 'string' &&
    sessionName === sessionId
  ) {
    const { year, month } = backupArchiveYearMonth('');
    return join(
      memoryRoot,
      '_archive',
      year,
      month,
      'sessions',
      sessionYear,
      sessionMonth,
      sessionDay,
      `${sessionName}.md`,
    );
  }
  return join(memoryRoot, sensitiveArchivePath(source.path));
}
