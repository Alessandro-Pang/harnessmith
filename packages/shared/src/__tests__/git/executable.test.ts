import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { resolveGitExecutable } from '@harnessmith/shared/git/executable';
import { test } from 'vitest';

test('Git executable resolution uses a trusted resolver cwd on Windows', () => {
  const resolved = resolveGitExecutable('win32', (command, options) => {
    assert.equal(command, 'git');
    assert.equal(options.cwd, dirname(process.execPath));
    return String.raw`C:\Program Files\Git\cmd\git.exe`;
  });

  assert.equal(resolved, String.raw`C:\Program Files\Git\cmd\git.exe`);
  assert.equal(resolveGitExecutable('linux'), 'git');
});
