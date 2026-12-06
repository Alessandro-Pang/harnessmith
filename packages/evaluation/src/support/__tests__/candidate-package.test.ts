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
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'vitest';
import {
  assertCandidateDependencies,
  copyCandidateDependencies,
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

/**
 * pnpm-style evaluator install: store-backed dependencies whose own dependencies are private store
 * siblings (two versions of `shared`), a pnpm `.bin` link, a workspace package, and dev tooling.
 */
function fakeRepository(): string {
  const root = directory('kyrbis-deps-repository-');
  const store = (id: string, name: string, manifest: object): string => {
    const path = join(root, 'node_modules/.pnpm', id, 'node_modules', name);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'package.json'), JSON.stringify({ name, ...manifest }));
    writeFileSync(join(path, 'index.js'), `module.exports = ${JSON.stringify(name)};\n`);
    return path;
  };
  const link = (target: string, path: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(target, path);
  };
  const commander = store('commander@1.0.0', 'commander', {
    version: '1.0.0',
    dependencies: { shared: '1.0.0' },
  });
  const prompts = store('@clack+prompts@1.0.0', '@clack/prompts', {
    version: '1.0.0',
    dependencies: { shared: '2.0.0' },
    optionalDependencies: { 'missing-optional': '1.0.0' },
  });
  const sharedOne = store('shared@1.0.0', 'shared', { version: '1.0.0' });
  link(sharedOne, join(root, 'node_modules/.pnpm/commander@1.0.0/node_modules/shared'));
  link(
    store('shared@2.0.0', 'shared', { version: '2.0.0' }),
    join(root, 'node_modules/.pnpm/@clack+prompts@1.0.0/node_modules/shared'),
  );
  link(join(sharedOne, 'index.js'), join(commander, 'node_modules/.bin/shared'));
  link(commander, join(root, 'node_modules/commander'));
  link(prompts, join(root, 'node_modules/@clack/prompts'));
  for (const name of ['@kyrbis/evaluation/catalog', 'vitest']) {
    mkdirSync(join(root, 'node_modules', name), { recursive: true });
  }
  return root;
}

function entries(path: string): string[] {
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = join(path, entry.name);
    return entry.isDirectory() ? [child, ...entries(child)] : [child];
  });
}

function resolvedVersion(fromPackage: string, name: string): string {
  const manifest = createRequire(join(fromPackage, 'package.json')).resolve(`${name}/package.json`);
  return (JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }).version;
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

test('a candidate gets a private copy of its declared dependencies and their closure', () => {
  try {
    const repository = fakeRepository();
    const packageRoot = candidateRoot({ commander: '1.0.0', '@clack/prompts': '1.0.0' });
    copyCandidateDependencies(packageRoot, repository);
    const modules = join(packageRoot, 'node_modules');
    assert.deepEqual(readdirSync(modules).sort(), ['@clack', 'commander']);
    const copied = entries(modules);
    assert.deepEqual(
      copied.filter((path) => lstatSync(path).isSymbolicLink()),
      [],
    );
    const candidate = realpathSync(packageRoot);
    assert.deepEqual(
      copied.filter((path) => !realpathSync(path).startsWith(`${candidate}/`)),
      [],
    );
    assert.equal(resolvedVersion(join(modules, 'commander'), 'shared'), '1.0.0');
    assert.equal(resolvedVersion(join(modules, '@clack/prompts'), 'shared'), '2.0.0');
    assert.equal(existsSync(join(modules, 'commander/node_modules/.bin')), false);
    assert.doesNotThrow(() => assertCandidateDependencies(packageRoot));
  } finally {
    cleanup();
  }
});

test('an unavailable or unsafe candidate dependency fails closed', () => {
  try {
    const repository = fakeRepository();
    assert.throws(
      () => copyCandidateDependencies(candidateRoot({ 'left-pad': '1.0.0' }), repository),
      /Repository dependency is unavailable: left-pad/,
    );
    assert.throws(
      () => copyCandidateDependencies(candidateRoot({ '../escape': '1.0.0' }), repository),
      /Invalid candidate dependency name: \.\.\/escape/,
    );
    assert.throws(
      () => copyCandidateDependencies(candidateRoot({}), directory('kyrbis-deps-empty-')),
      /Repository dependencies are unavailable/,
    );
    rmSync(join(repository, 'node_modules/.pnpm/commander@1.0.0/node_modules/shared'));
    assert.throws(
      () => copyCandidateDependencies(candidateRoot({ commander: '1.0.0' }), repository),
      /Repository dependency is unavailable: shared \(required by commander\)/,
    );
  } finally {
    cleanup();
  }
});

test('the clean-room check rejects a linked, symlinked, or widened candidate node_modules', () => {
  try {
    const repository = fakeRepository();
    const linked = candidateRoot({ commander: '1.0.0' });
    symlinkSync(join(repository, 'node_modules'), join(linked, 'node_modules'));
    assert.throws(() => assertCandidateDependencies(linked), /node_modules must not be a link/);
    const symlinked = candidateRoot({ commander: '1.0.0' });
    mkdirSync(join(symlinked, 'node_modules'));
    symlinkSync(
      realpathSync(join(repository, 'node_modules/commander')),
      join(symlinked, 'node_modules/commander'),
    );
    assert.throws(
      () => assertCandidateDependencies(symlinked),
      /dependencies must be private copies, found links: \[node_modules\/commander\]/,
    );
    const widened = candidateRoot({ commander: '1.0.0' });
    copyCandidateDependencies(widened, repository);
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
