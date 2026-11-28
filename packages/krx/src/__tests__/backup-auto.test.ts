import { expect, test } from 'vitest';
import { automaticBackupProject } from '../lib/backup/git/backup-auto.js';

test('confirmed memory writes trigger an upload only with explicit confirmation', () => {
  expect(automaticBackupProject(['memory', 'curate', '/project'])).toBeUndefined();
  expect(automaticBackupProject(['memory', 'curate', '/project', '--yes'])).toBe('/project');
  expect(automaticBackupProject(['memory', 'archive', '/project'])).toBe('/project');
  expect(automaticBackupProject(['memory', 'archive', 'global'])).toBeUndefined();
  expect(automaticBackupProject(['task', 'checkpoint', '--project=/project'])).toBe('/project');
});
