import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { NpmPackageTarball } from '../../../../scripts/release/package/npm-tarball.js';

/**
 * Evaluator-only data (scenario catalogs, oracles, record schemas). The release contract rejects a
 * candidate that ships it; the evaluator reads it from its own repository instead.
 */
const evaluatorOnlyPrefix = 'packages/evaluation/';
const dependencyName = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/u;

export function isEvaluatorOnlyCandidatePath(path: string): boolean {
  return path.startsWith(evaluatorOnlyPrefix);
}

/**
 * Write a package's runtime files into a disposable package root. Frozen baseline artifacts can
 * predate the release contract and still carry evaluator-only data, so it is skipped here: the
 * agent under test must never read its own pass and forbidden criteria.
 */
export function materializeCandidate(
  tarball: Pick<NpmPackageTarball, 'files'>,
  packageRoot: string,
  options: { overwrite?: boolean } = {},
): void {
  for (const [path, content] of tarball.files) {
    if (isEvaluatorOnlyCandidatePath(path)) continue;
    const target = join(packageRoot, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, options.overwrite ? undefined : { flag: 'wx' });
  }
}

function declaredDependencies(packageRoot: string): string[] {
  const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  const names = Object.keys(manifest.dependencies ?? {}).sort();
  for (const name of names) {
    if (!dependencyName.test(name)) throw new Error(`Invalid candidate dependency name: ${name}`);
  }
  return names;
}

/**
 * Link only the candidate's declared production dependencies from the evaluator repository.
 * Linking the repository `node_modules` wholesale would also expose evaluator workspace packages
 * such as `@kyrbis/evaluation`, which carry the pass and forbidden criteria.
 */
export function linkCandidateDependencies(packageRoot: string, repositoryRoot: string): void {
  const installed = join(repositoryRoot, 'node_modules');
  if (!existsSync(installed)) throw new Error('Repository dependencies are unavailable');
  const names = declaredDependencies(packageRoot);
  mkdirSync(join(packageRoot, 'node_modules'), { recursive: true });
  for (const name of names) {
    const source = join(installed, name);
    if (!existsSync(source)) throw new Error(`Repository dependency is unavailable: ${name}`);
    const target = join(packageRoot, 'node_modules', name);
    mkdirSync(dirname(target), { recursive: true });
    symlinkSync(realpathSync(source), target);
  }
}

/** The candidate's `node_modules` must hold exactly its declared dependencies. */
export function assertCandidateDependencies(packageRoot: string): void {
  const modules = join(packageRoot, 'node_modules');
  if (lstatSync(modules).isSymbolicLink()) {
    throw new Error('clean-room package node_modules must not be a link');
  }
  const visible = readdirSync(modules).flatMap((name) =>
    name.startsWith('@')
      ? readdirSync(join(modules, name)).map((child) => `${name}/${child}`)
      : [name],
  );
  const declared = declaredDependencies(packageRoot);
  const unexpected = visible.filter((name) => !declared.includes(name)).sort();
  const missing = declared.filter((name) => !visible.includes(name));
  if (unexpected.length > 0 || missing.length > 0) {
    throw new Error(
      `clean-room package dependencies differ from the candidate: unexpected [${unexpected.join(', ')}], missing [${missing.join(', ')}]`,
    );
  }
}
