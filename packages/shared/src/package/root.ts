import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export type PackageRootPredicate = (root: string, manifest: Record<string, unknown>) => boolean;

/** Walk upward without caching or imposing the caller's failure and identity policy. */
export function findPackageRoot(start: string, predicate: PackageRootPredicate): string | null {
  let current = resolve(start);
  for (;;) {
    try {
      const manifest = JSON.parse(readFileSync(join(current, 'package.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      if (predicate(current, manifest)) return current;
    } catch {
      // Missing or malformed manifests do not identify a package root.
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}
