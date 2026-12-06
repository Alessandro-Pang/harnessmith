import {
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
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

interface InstalledManifest {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

/** Name to version of every package Node resolution reaches from one nesting level. */
type VisiblePackages = ReadonlyMap<string, string | undefined>;

/** Bounds a pathological closure whose dependency versions keep alternating. */
const maximumNestingDepth = 32;

function installedManifest(packageDirectory: string): InstalledManifest {
  return JSON.parse(
    readFileSync(join(packageDirectory, 'package.json'), 'utf8'),
  ) as InstalledManifest;
}

/** Runtime dependency names; only plain `dependencies` are required. */
function runtimeDependencies(manifest: InstalledManifest): Map<string, boolean> {
  const required = new Map<string, boolean>();
  for (const name of Object.keys(manifest.peerDependencies ?? {})) required.set(name, false);
  for (const name of Object.keys(manifest.dependencies ?? {})) required.set(name, true);
  for (const name of Object.keys(manifest.optionalDependencies ?? {})) required.set(name, false);
  for (const name of required.keys()) {
    if (!dependencyName.test(name)) throw new Error(`Invalid candidate dependency name: ${name}`);
  }
  return required;
}

/** Resolve a dependency the way Node does from an installed package, never leaving the install. */
function resolveInstalled(
  fromPackage: string,
  name: string,
  installRoot: string,
): string | undefined {
  for (
    let directory = fromPackage;
    directory.startsWith(installRoot);
    directory = dirname(directory)
  ) {
    if (basename(directory) !== 'node_modules') {
      const candidate = join(directory, 'node_modules', name);
      if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    }
    if (directory === installRoot) break;
  }
  return undefined;
}

function copyPackageFiles(source: string, target: string): void {
  const ownModules = join(source, 'node_modules');
  cpSync(source, target, {
    recursive: true,
    dereference: true,
    mode: constants.COPYFILE_FICLONE,
    filter: (path) => path !== ownModules,
  });
}

function copyInstalledPackage(
  source: string,
  target: string,
  visible: VisiblePackages,
  installRoot: string,
  depth: number,
): void {
  if (depth > maximumNestingDepth) {
    throw new Error(`Candidate dependency closure is too deep at ${relative(installRoot, source)}`);
  }
  copyPackageFiles(source, target);
  const manifest = installedManifest(source);
  const nested = new Map(visible);
  const children: Array<[string, string]> = [];
  for (const [name, required] of runtimeDependencies(manifest)) {
    const dependency = resolveInstalled(source, name, installRoot);
    if (dependency === undefined) {
      if (!required) continue;
      throw new Error(
        `Repository dependency is unavailable: ${name} (required by ${manifest.name ?? source})`,
      );
    }
    const version = installedManifest(dependency).version;
    if (visible.has(name) && visible.get(name) === version) continue;
    nested.set(name, version);
    children.push([name, dependency]);
  }
  for (const [name, dependency] of children) {
    copyInstalledPackage(
      dependency,
      join(target, 'node_modules', name),
      nested,
      installRoot,
      depth + 1,
    );
  }
}

/**
 * Copy the candidate's declared production dependencies and their runtime closure from the
 * evaluator repository into a private, nested `node_modules`. A link would hand the Host the
 * evaluator repository path (`readlink`, resolved module paths, stack traces) and share mutable
 * files across runs. Linking the repository `node_modules` wholesale would also expose evaluator
 * workspace packages such as `@kyrbis/evaluation`, which carry the pass and forbidden criteria.
 */
export function copyCandidateDependencies(packageRoot: string, repositoryRoot: string): void {
  const installed = join(repositoryRoot, 'node_modules');
  if (!existsSync(installed)) throw new Error('Repository dependencies are unavailable');
  const installRoot = dirname(realpathSync(installed));
  const sources = new Map<string, string>();
  for (const name of declaredDependencies(packageRoot)) {
    const source = join(installed, name);
    if (!existsSync(join(source, 'package.json'))) {
      throw new Error(`Repository dependency is unavailable: ${name}`);
    }
    sources.set(name, realpathSync(source));
  }
  const visible = new Map(
    [...sources].map(([name, source]) => [name, installedManifest(source).version]),
  );
  mkdirSync(join(packageRoot, 'node_modules'), { recursive: true });
  for (const [name, source] of sources) {
    copyInstalledPackage(source, join(packageRoot, 'node_modules', name), visible, installRoot, 0);
  }
}

function linkedEntries(directory: string, packageRoot: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) return [relative(packageRoot, path)];
    return entry.isDirectory() ? linkedEntries(path, packageRoot) : [];
  });
}

/** The candidate's `node_modules` must hold exactly its declared dependencies, as private copies. */
export function assertCandidateDependencies(packageRoot: string): void {
  const modules = join(packageRoot, 'node_modules');
  if (lstatSync(modules).isSymbolicLink()) {
    throw new Error('clean-room package node_modules must not be a link');
  }
  const links = linkedEntries(modules, packageRoot);
  if (links.length > 0) {
    throw new Error(
      `clean-room package dependencies must be private copies, found links: [${links.join(', ')}]`,
    );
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
