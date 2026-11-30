import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { onTestFinished, test } from 'vitest';
import { initGlobal, initPersonal, initProject } from '../../commands/init.js';
import { resolveMemoryRoot } from '../../commands/memory/memory.js';
import { contextSearch } from '../../commands/search/search.js';
import {
  parseRepositoryMap,
  renderRepositoryMap,
} from '../../lib/repository-map/repository-map.js';
import { capturedIo, elementAt, harnessRuntime } from '../helpers/harness.js';

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-memory-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('global memory initialization participates in the shared root lock', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root);
  mkdirSync(runtime.memoryHome, { recursive: true });
  const release = lockfile.lockSync(runtime.memoryHome, { realpath: false });
  onTestFinished(() => release());

  assert.throws(() => initGlobal(runtime, capturedIo()), /memory is being updated/i);
  assert.equal(existsSync(join(runtime.memoryHome, 'metadata.sqlite')), false);
});

test('personal overlay initialization leaves existing content unchanged', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root);
  initPersonal(runtime, capturedIo());
  const rules = join(runtime.personalHome, 'AGENTS.md');
  const edited = readFileSync(rules, 'utf8').replace(
    `${runtime.personalHome}/projects/repository-map.md`,
    '~/.krx-harness/projects/repository-map.md',
  );
  writeFileSync(rules, edited);

  const io = capturedIo();
  initPersonal(runtime, io);

  assert.match(elementAt(io.logs, 0), /already initialized/);
  assert.equal(readFileSync(rules, 'utf8'), edited);
});

test('personal overlay initialization is idempotent and preserves user rules', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root);
  initPersonal(runtime, capturedIo());
  const rules = join(runtime.personalHome, 'AGENTS.md');
  writeFileSync(rules, `${readFileSync(rules, 'utf8')}\nuser rule\n`);
  initPersonal(runtime, capturedIo());
  assert.match(readFileSync(rules, 'utf8'), /user rule/);
  const canonicalMap = readFileSync(
    join(runtime.personalHome, 'projects', 'repository-map.yaml'),
    'utf8',
  );
  assert.ok(canonicalMap);
  // The empty personal map view must match the real generator, not a static template.
  assert.equal(
    readFileSync(join(runtime.personalHome, 'projects', 'repository-map.md'), 'utf8'),
    renderRepositoryMap(parseRepositoryMap(canonicalMap)),
  );
});

test('personal overlay initialization rejects concurrent writers', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root);
  mkdirSync(runtime.personalHome, { recursive: true });
  const release = lockfile.lockSync(runtime.personalHome, { realpath: false });
  onTestFinished(() => release());

  assert.throws(() => initPersonal(runtime, capturedIo()), /personal overlay is being updated/i);
  assert.equal(existsSync(join(runtime.personalHome, 'AGENTS.md')), false);
});

test('project initialization leaves host ignore rules and the checkout untouched', () => {
  const root = temporaryRoot();
  const project = join(root, 'project');
  const nested = join(project, 'packages', 'app');
  mkdirSync(nested, { recursive: true });
  execFileSync('git', ['-C', project, 'init', '-q']);
  writeFileSync(join(project, '.gitignore'), 'node_modules/\n');
  writeFileSync(join(project, '.ignore'), 'generated/\n');
  const runtime = harnessRuntime(root);

  initProject(runtime, nested, capturedIo());
  initProject(runtime, nested, capturedIo());
  assert.equal(readFileSync(join(project, '.gitignore'), 'utf8'), 'node_modules/\n');
  assert.equal(readFileSync(join(project, '.ignore'), 'utf8'), 'generated/\n');
  for (const name of ['.gitignore', '.ignore']) {
    assert.equal(existsSync(join(resolveMemoryRoot(runtime, project), name)), false);
    assert.equal(existsSync(join(project, name === '.gitignore' ? '.gitignore' : '.ignore')), true);
  }
  assert.equal(existsSync(join(project, '.agent-docs')), false);
  // The managed schema 2 layout never writes the legacy Markdown fact source.
  assert.equal(existsSync(join(resolveMemoryRoot(runtime, project), 'core.md')), false);
  assert.equal(existsSync(join(resolveMemoryRoot(runtime, project), 'metadata.sqlite')), true);
  assert.throws(() => initProject(runtime, join(root, 'missing')), /does not exist/);
});

test('project initialization rejects a symlinked memory root', () => {
  const root = temporaryRoot();
  const project = join(root, 'project');
  const outside = join(root, 'outside');
  mkdirSync(project, { recursive: true });
  mkdirSync(outside, { recursive: true });
  symlinkSync(outside, join(project, '.agent-docs'), 'dir');

  assert.throws(
    () => initProject(harnessRuntime(root), project, capturedIo()),
    /symbolic link|symlink/i,
  );
  assert.equal(existsSync(join(outside, 'metadata.sqlite')), false);
});

test('project initialization participates in the project memory root lock', () => {
  const root = temporaryRoot();
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  const runtime = harnessRuntime(root);
  const storeRoot = join(root, 'host', 'project-memory');
  mkdirSync(storeRoot, { recursive: true });
  execFileSync('git', ['-C', project, 'init', '-q']);
  const release = lockfile.lockSync(storeRoot, { realpath: false });
  onTestFinished(() => release());

  assert.throws(() => initProject(runtime, project, capturedIo()), /memory is being updated/i);
  assert.equal(existsSync(join(storeRoot, 'projects')), false);
  assert.equal(existsSync(join(project, '.gitignore')), false);
});

test('context search combines Harness, global memory, project memory, and project apps/docs/site', () => {
  const root = temporaryRoot();
  const project = join(root, 'project');
  mkdirSync(join(project, 'docs'), { recursive: true });
  writeFileSync(join(project, 'docs', 'architecture.md'), '# UniqueContextNeedle\n');
  const runtime = harnessRuntime(root, { docsRoot: join(project, 'empty-docs') });
  assert.equal(contextSearch(runtime, 'uniquecontextneedle', project, capturedIo()), 0);
  assert.equal(contextSearch(runtime, 'not-present-anywhere', project, capturedIo()), 1);
});
