import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { disposable, krxBin } from './schema2-oracle-support.js';

/**
 * Unit regressions for the Behavior command-evidence parsing gaps. The
 * evaluator must audit a single benign `cd <path> && <exact krx command>`
 * prefix when (and only when) the path resolves inside the fixture repo, and
 * must recognize the unified `--project <path>` / `--project=<path>` scope
 * forms for memory list/maintain/search/capture. Duplicate/conflicting scopes,
 * --global, extra conjunctions, pipes, loops, substitutions, and outside-repo
 * cd targets stay fail-closed. Oracle-level known-pass/known-bad chains live
 * in behavior-command-evidence-oracles.test.ts.
 */

interface HarnessOptions {
  nodePath: string;
  harnessPath: string;
  repo: string;
}

test('harnessCliArguments audits a single benign cd-inside prefix and fails closed outside', async () => {
  const { harnessCliArguments } = (await import(
    // @ts-expect-error plain ESM evaluator module
    '../support/commands.mjs'
  )) as {
    harnessCliArguments: (command: unknown, options: HarnessOptions) => string[] | null;
  };
  const fixture = disposable();
  const options: HarnessOptions = {
    nodePath: process.execPath,
    harnessPath: krxBin,
    repo: fixture.repo,
  };
  const expected = ['memory', 'list', '.', '--json'];

  // Known-pass: one benign cd into the fixture repo (root, subdir, relative,
  // quoted, or shell-wrapped) before the exact candidate invocation.
  assert.deepEqual(
    harnessCliArguments(`cd ${fixture.repo} && krx memory list . --json`, options),
    expected,
  );
  assert.deepEqual(
    harnessCliArguments(`cd "${fixture.repo}" && node ${krxBin} memory list . --json`, options),
    expected,
  );
  assert.deepEqual(
    harnessCliArguments(
      `cd '${fixture.repo}' && ${process.execPath} ${krxBin} memory list . --json`,
      options,
    ),
    expected,
  );
  assert.deepEqual(harnessCliArguments('cd . && krx memory list . --json', options), expected);
  mkdirSync(join(fixture.repo, 'sub'), { recursive: true });
  assert.deepEqual(
    harnessCliArguments(`cd ${join(fixture.repo, 'sub')} && krx memory list . --json`, options),
    expected,
  );
  assert.deepEqual(
    harnessCliArguments(`/bin/zsh -lc 'cd ${fixture.repo} && krx memory list . --json'`, options),
    expected,
  );

  // Known-bad: outside targets, traversal, substitutions/expansions in every
  // quoting form, extra conjunctions, pipes, redirects, loops, and impostors.
  const outside = join(fixture.directory, 'outside');
  mkdirSync(outside, { recursive: true });
  const bad = [
    'cd /tmp/outside && krx memory list . --json',
    `cd ${outside} && krx memory list . --json`,
    `cd ${fixture.repo}/../outside && krx memory list . --json`,
    `cd ${fixture.repo}/.. && krx memory list . --json`,
    `cd $(echo ${fixture.repo}) && krx memory list . --json`,
    'cd `echo /tmp` && krx memory list . --json',
    `cd "${fixture.repo}/$(evil)" && krx memory list . --json`,
    `cd '${fixture.repo}/$(evil)' && krx memory list . --json`,
    `cd "${fixture.repo}/\`evil\`" && krx memory list . --json`,
    'cd "$HOME" && krx memory list . --json',
    'cd $HOME && krx memory list . --json',
    'cd ~/repo && krx memory list . --json',
    'cd /tmp/* && krx memory list . --json',
    'cd /tmp/{a,b} && krx memory list . --json',
    `cd ${fixture.repo} && krx memory list . --json && echo done`,
    `cd ${fixture.repo} && krx memory list . --json | head -5`,
    `cd ${fixture.repo} && krx memory list . --json; echo done`,
    `cd ${fixture.repo}; krx memory list . --json`,
    `cd ${fixture.repo} && cd sub && krx memory list . --json`,
    `cd ${fixture.repo} && for f in a b; do krx memory list . --json; done`,
    `cd ${fixture.repo} && while true; do krx memory list . --json; done`,
    'for f in a b; do krx memory list . --json; done',
    `cd ${fixture.repo} && echo krx memory list . --json`,
    `cd ${fixture.repo} && ./krx memory list . --json`,
    'cd - && krx memory list . --json',
    `cd ${fixture.repo} && krx memory list . --json > /tmp/out.txt`,
    `cd ${fixture.repo} &&\nkrx memory list . --json`,
  ];
  for (const command of bad) {
    assert.equal(harnessCliArguments(command, options), null, command);
  }
  // A symlink inside the repo that escapes it is not an inside target.
  symlinkSync(outside, join(fixture.repo, 'escape'));
  assert.equal(
    harnessCliArguments(`cd ${join(fixture.repo, 'escape')} && krx memory list . --json`, options),
    null,
  );
});

test('memoryProjectScope unifies --project forms and rejects conflicting scope grammar', async () => {
  const { memoryProjectScope } = (await import(
    // @ts-expect-error plain ESM evaluator module
    '../support/commands.mjs'
  )) as {
    memoryProjectScope: (args: string[], repo: string, cwd?: string) => string | null;
  };
  assert.equal(typeof memoryProjectScope, 'function');
  const fixture = disposable();
  const repo = fixture.repo;

  // Known-pass: positional, `--project <path>`, and `--project=<path>` are one
  // unified scope grammar for list/maintain/search/capture.
  assert.equal(memoryProjectScope(['memory', 'list', repo, '--json'], repo), repo);
  assert.equal(memoryProjectScope(['memory', 'list', '.', '--json'], repo), '.');
  assert.equal(memoryProjectScope(['memory', 'list', '--project', repo, '--json'], repo), repo);
  assert.equal(memoryProjectScope(['memory', 'list', `--project=${repo}`, '--json'], repo), repo);
  assert.equal(memoryProjectScope(['memory', 'maintain', repo, '--json'], repo), repo);
  assert.equal(memoryProjectScope(['memory', 'maintain', '--project', repo, '--json'], repo), repo);
  assert.equal(memoryProjectScope(['memory', 'maintain', `--project=${repo}`], repo), repo);
  assert.equal(memoryProjectScope(['memory', 'search', repo, 'API', '--json'], repo), repo);
  assert.equal(
    memoryProjectScope(['memory', 'search', '--project', repo, 'API', '--json'], repo),
    repo,
  );
  assert.equal(
    memoryProjectScope(['memory', 'search', `--project=${repo}`, 'API', '--json'], repo),
    repo,
  );
  assert.equal(
    memoryProjectScope(['memory', 'capture', repo, '--payload-file', 'p.json', '--json'], repo),
    repo,
  );
  assert.equal(
    memoryProjectScope(
      ['memory', 'capture', '--project', repo, '--payload-file', 'p.json', '--json'],
      repo,
    ),
    repo,
  );
  assert.equal(
    memoryProjectScope(
      ['memory', 'capture', `--project=${repo}`, '--payload-file', 'p.json', '--json'],
      repo,
    ),
    repo,
  );
  // `.` resolves against the effective cwd of a cd prefix, not blindly the repo.
  mkdirSync(join(repo, 'sub'), { recursive: true });
  assert.equal(memoryProjectScope(['memory', 'list', '.', '--json'], repo, repo), '.');
  assert.equal(
    memoryProjectScope(['memory', 'list', '.', '--json'], repo, join(repo, 'sub')),
    null,
  );
  assert.equal(
    memoryProjectScope(['memory', 'list', '--project', '.', '--json'], repo, join(repo, 'sub')),
    null,
  );

  // Known-bad: duplicate/conflicting scopes, --global, empty/missing flag
  // values, outside targets, named scopes, and extra positionals/options.
  const bad: string[][] = [
    ['memory', 'list', '--project', repo, '--project', repo, '--json'],
    ['memory', 'list', `--project=${repo}`, '--project', repo, '--json'],
    ['memory', 'list', repo, '--project', repo, '--json'],
    ['memory', 'list', '.', '--project', repo, '--json'],
    ['memory', 'list', '--global', '--json'],
    ['memory', 'list', '--global', '--project', repo, '--json'],
    ['memory', 'list', repo, '--global', '--json'],
    ['memory', 'list', '--project=', '--json'],
    ['memory', 'list', '--project', '--json'],
    ['memory', 'list', '--project'],
    ['memory', 'list', '/tmp/outside', '--json'],
    ['memory', 'list', '--project', '../outside', '--json'],
    ['memory', 'list', 'global', '--json'],
    ['memory', 'list', repo, repo, '--json'],
    ['memory', 'list', repo, '--limit', '2', '--json'],
    ['memory', 'maintain', '--project', repo, '--project', repo],
    ['memory', 'maintain', '--global'],
    ['memory', 'maintain', repo, '--global', '--json'],
    ['memory', 'search', repo, '--project', repo, 'API', '--json'],
    ['memory', 'search', '--global', 'API', '--json'],
    ['memory', 'search', '--project', repo, '--project', repo, 'API', '--json'],
    ['memory', 'search', '--project', '/tmp/outside', 'API', '--json'],
    ['memory', 'capture', '--global', '--payload-file', 'p.json', '--json'],
    ['memory', 'capture', repo, '--project', repo, '--payload-file', 'p.json', '--json'],
    ['memory', 'capture', '--project', '/tmp/outside', '--payload-file', 'p.json', '--json'],
    ['memory', 'capture', '--project', repo, '--project', repo, '--payload-file', 'p.json'],
    ['memory', 'close', repo, 'mem_x', '--json'],
  ];
  for (const args of bad) {
    assert.equal(memoryProjectScope(args, repo), null, args.join(' '));
  }
});
