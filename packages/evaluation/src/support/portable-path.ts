/** Persist evidence paths and digest inputs with one cross-platform separator. */
export function toPosixPath(path: string): string {
  return path.replaceAll('\\', '/');
}
