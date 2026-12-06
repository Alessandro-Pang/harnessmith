import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, relative } from 'node:path';
import { afterEach, test } from 'vitest';
import { hostSearchPath } from '../host-search-path.js';
import { repositoryRoot } from '../repository-root.js';

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

test('the Host search path drops every entry inside the evaluator repository', () => {
  const inherited = [
    '/work/evaluator/node_modules/.bin',
    '/usr/bin',
    '/work/evaluator',
    '/work/evaluator-other/bin',
    '/work/evaluator/packages/evaluation/node_modules/.bin/',
  ].join(delimiter);

  assert.equal(
    hostSearchPath(['/fixture/shim', inherited, undefined, '', '/opt/node/bin'], '/work/evaluator'),
    ['/fixture/shim', '/usr/bin', '/work/evaluator-other/bin', '/opt/node/bin'].join(delimiter),
  );
});

test('a symlinked evaluator checkout is recognized through either path', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-search-path-'));
  directories.push(root);
  const real = join(root, 'real');
  const alias = join(root, 'alias');
  mkdirSync(join(real, 'node_modules', '.bin'), { recursive: true });
  symlinkSync(real, alias);

  assert.equal(hostSearchPath([join(real, 'node_modules', '.bin'), '/usr/bin'], alias), '/usr/bin');
  assert.equal(hostSearchPath([join(alias, 'node_modules', '.bin'), '/usr/bin'], real), '/usr/bin');
});

function evaluationSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : evaluationSources(path);
    return /\.(?:ts|mjs)$/u.test(entry.name) ? [path] : [];
  });
}

test('no Host environment takes its search path from the raw inherited PATH', () => {
  const offenders = evaluationSources(join(repositoryRoot, 'packages', 'evaluation', 'src'))
    .filter((file) => {
      const text = readFileSync(file, 'utf8');
      return [...text.matchAll(/\b(?:process\.env|ambient)\.PATH\b/gu)].some((match) => {
        const before = text.slice(Math.max(0, match.index - 200), match.index);
        const key = before.lastIndexOf('PATH:');
        return key !== -1 && !before.slice(key).includes('hostSearchPath(');
      });
    })
    .map((file) => relative(repositoryRoot, file))
    .sort();

  assert.deepEqual(offenders, []);
});
