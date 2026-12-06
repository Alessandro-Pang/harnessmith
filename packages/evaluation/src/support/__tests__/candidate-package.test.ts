import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'vitest';
import {
  assertCandidateDependencies,
  linkCandidateDependencies,
  materializeCandidate,
} from '../candidate-package.js';
import { repositoryRoot } from '../repository-root.js';

const temporary: string[] = [];

function directory(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), prefix));
  temporary.push(path);
  return path;
}

function cleanup(): void {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
}

/** pnpm-style evaluator install: a store-backed direct dependency, a workspace package, dev tooling. */
function fakeRepository(): string {
  const root = directory('kyrbis-deps-repository-');
  const store = join(root, 'node_modules/.pnpm/commander@1.0.0/node_modules/commander');
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, 'package.json'), '{"name":"commander"}');
  symlinkSync(store, join(root, 'node_modules/commander'));
  for (const name of ['@clack/prompts', '@kyrbis/evaluation/catalog', 'vitest']) {
    mkdirSync(join(root, 'node_modules', name), { recursive: true });
  }
  return root;
}

function candidateRoot(dependencies: Record<string, string>): string {
  const root = directory('kyrbis-deps-candidate-');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'kyrbis', dependencies }));
  return root;
}

function sourceFiles(path: string): string[] {
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = join(path, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(child);
    return /\.(?:ts|mjs)$/u.test(entry.name) ? [child] : [];
  });
}

test('a frozen baseline that still ships evaluator-only data is materialized without it', () => {
  const packageRoot = directory('kyrbis-candidate-');
  const files = new Map([
    ['bin/krx.mjs', Buffer.from('runtime')],
    ['template/skills/krx-harness/SKILL.md', Buffer.from('skill')],
    ['packages/evaluation/catalog/memory/scenarios.v1.json', Buffer.from('{"scenarios":[]}')],
    ['packages/evaluation/schemas/run.schema.json', Buffer.from('{}')],
  ]);
  try {
    materializeCandidate({ files }, packageRoot);
    assert.equal(readFileSync(join(packageRoot, 'bin/krx.mjs'), 'utf8'), 'runtime');
    assert.equal(
      readFileSync(join(packageRoot, 'template/skills/krx-harness/SKILL.md'), 'utf8'),
      'skill',
    );
    assert.equal(existsSync(join(packageRoot, 'packages')), false);
  } finally {
    cleanup();
  }
});

test('a candidate sees only its declared dependencies, never evaluator workspace packages', () => {
  try {
    const repository = fakeRepository();
    const packageRoot = candidateRoot({ commander: '1.0.0', '@clack/prompts': '1.0.0' });
    linkCandidateDependencies(packageRoot, repository);
    const modules = join(packageRoot, 'node_modules');
    assert.equal(lstatSync(modules).isSymbolicLink(), false);
    assert.deepEqual(readdirSync(modules).sort(), ['@clack', 'commander']);
    assert.equal(
      realpathSync(join(modules, 'commander')),
      realpathSync(join(repository, 'node_modules/.pnpm/commander@1.0.0/node_modules/commander')),
    );
    assert.equal(existsSync(join(modules, '@kyrbis')), false);
    assert.equal(existsSync(join(modules, 'vitest')), false);
    assert.doesNotThrow(() => assertCandidateDependencies(packageRoot));
  } finally {
    cleanup();
  }
});

test('an unavailable or unsafe candidate dependency fails closed', () => {
  try {
    const repository = fakeRepository();
    assert.throws(
      () => linkCandidateDependencies(candidateRoot({ 'left-pad': '1.0.0' }), repository),
      /Repository dependency is unavailable: left-pad/,
    );
    assert.throws(
      () => linkCandidateDependencies(candidateRoot({ '../escape': '1.0.0' }), repository),
      /Invalid candidate dependency name: \.\.\/escape/,
    );
    assert.throws(
      () => linkCandidateDependencies(candidateRoot({}), directory('kyrbis-deps-empty-')),
      /Repository dependencies are unavailable/,
    );
  } finally {
    cleanup();
  }
});

test('the clean-room check rejects a linked or widened candidate node_modules', () => {
  try {
    const repository = fakeRepository();
    const linked = candidateRoot({ commander: '1.0.0' });
    symlinkSync(join(repository, 'node_modules'), join(linked, 'node_modules'));
    assert.throws(() => assertCandidateDependencies(linked), /node_modules must not be a link/);
    const widened = candidateRoot({ commander: '1.0.0' });
    linkCandidateDependencies(widened, repository);
    mkdirSync(join(widened, 'node_modules/@kyrbis/evaluation'), { recursive: true });
    assert.throws(
      () => assertCandidateDependencies(widened),
      /unexpected \[@kyrbis\/evaluation\], missing \[\]/,
    );
  } finally {
    cleanup();
  }
});

test('no fixture links the whole evaluator node_modules into a candidate', () => {
  const offenders = sourceFiles(join(repositoryRoot, 'packages/evaluation/src'))
    .filter((path) =>
      /symlinkSync\([^;]*node_modules|symlinkSync\(dependencies\b/u.test(
        readFileSync(path, 'utf8'),
      ),
    )
    .map((path) => relative(repositoryRoot, path));
  assert.deepEqual(offenders, []);
});
