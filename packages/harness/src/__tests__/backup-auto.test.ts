import { expect, test } from 'vitest';
import { automaticBackupProject } from '../lib/backup/backup-auto.js';

test('proposal-only memory migration never triggers an upload', () => {
  expect(automaticBackupProject(['memory', 'migrate', '/project'])).toBeUndefined();
  expect(automaticBackupProject(['memory', 'migrate', '/project', '--apply'])).toBe('/project');
  expect(automaticBackupProject(['memory', 'curate', '/project'])).toBeUndefined();
  expect(automaticBackupProject(['memory', 'curate', '/project', '--yes'])).toBe('/project');
  expect(automaticBackupProject(['task', 'checkpoint', '--project=/project'])).toBe('/project');
});
