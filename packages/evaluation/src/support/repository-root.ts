import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Canonical package and repository roots shared by entrypoints, independent of module depth. */
export const evaluationPackageRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const repositoryRoot = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
