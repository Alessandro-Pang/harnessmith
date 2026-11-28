import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Resolve both inputs before testing lexical containment. */
export function isPathInside(root: string, target: string): boolean {
  const path = relative(resolve(root), resolve(target));
  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path));
}

function entryIfPresent(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
}

/** True when `path` exists as any entry, including a dangling symlink. */
export function entryExists(path: string): boolean {
  return entryIfPresent(path) !== undefined;
}

export function isSymlink(path: string): boolean {
  return entryIfPresent(path)?.isSymbolicLink() ?? false;
}

/** Resolve every existing prefix while retaining a not-yet-created suffix. */
export function canonicalPath(input: string): string {
  let current = resolve(input);
  const suffix: string[] = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    suffix.unshift(basename(current));
    current = parent;
  }
  const canonical = existsSync(current) ? realpathSync.native(current) : current;
  return resolve(canonical, ...suffix);
}

export function sameExistingPath(left: string, right: string): boolean {
  try {
    return Boolean(
      entryIfPresent(left) && entryIfPresent(right) && canonicalPath(left) === canonicalPath(right),
    );
  } catch {
    return false;
  }
}

export function sameCanonicalPath(left: string, right: string): boolean {
  const identity = (path: string) => {
    const canonical = canonicalPath(path).normalize('NFC');
    return process.platform === 'win32' || process.platform === 'darwin'
      ? canonical.toLocaleLowerCase('en-US')
      : canonical;
  };
  return identity(left) === identity(right);
}

export type SafePathFailureKind = 'escape' | 'symlink' | 'resolves-outside';

export class SafePathError extends Error {
  constructor(
    readonly kind: SafePathFailureKind,
    readonly path: string,
  ) {
    const message =
      kind === 'escape'
        ? `Unsafe path escapes its authorized root: ${path}`
        : kind === 'symlink'
          ? `Unsafe path contains a symbolic link: ${path}`
          : `Unsafe path resolves outside its authorized root: ${path}`;
    super(message);
    this.name = 'SafePathError';
  }
}

/** Validate lexical containment, reject every existing symlink segment, and verify canonical containment. */
export function assertSafePath(root: string, target: string): void {
  const authorizedRoot = resolve(root);
  const requested = resolve(target);
  if (!isPathInside(authorizedRoot, requested)) {
    throw new SafePathError('escape', requested);
  }

  let current = authorizedRoot;
  for (const component of ['', ...relative(authorizedRoot, requested).split(sep).filter(Boolean)]) {
    if (component) current = join(current, component);
    if (entryIfPresent(current)?.isSymbolicLink()) {
      throw new SafePathError('symlink', current);
    }
  }

  if (!isPathInside(canonicalPath(authorizedRoot), canonicalPath(requested))) {
    throw new SafePathError('resolves-outside', requested);
  }
}
