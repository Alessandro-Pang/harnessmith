import { expect, test } from 'vitest';
import { automaticBackupProject } from '../lib/backup/git/backup-auto.js';

test('confirmed memory writes trigger an upload only with explicit confirmation', () => {
  expect(automaticBackupProject(['memory', 'curate', '/project'])).toBeUndefined();
  expect(automaticBackupProject(['memory', 'curate', '/project', '--yes'])).toBe('/project');
  expect(automaticBackupProject(['memory', 'archive', '/project'])).toBe('/project');
  expect(automaticBackupProject(['memory', 'archive', 'global'])).toBeUndefined();
  expect(automaticBackupProject(['task', 'checkpoint', '--project=/project'])).toBe('/project');
});

test('current schema 2 Memory writes trigger backup and removed commands do not', () => {
  for (const action of ['capture', 'capture-handoff', 'recover', 'close']) {
    expect(automaticBackupProject(['memory', action, '/project'])).toBe('/project');
  }
  expect(automaticBackupProject(['memory', 'shared-write', '/project'])).toBe('/project');
  for (const action of ['capture-input', 'capture-finding', 'capture-experience', 'repair']) {
    expect(automaticBackupProject(['memory', action, '/project'])).toBeUndefined();
  }
});
