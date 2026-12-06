import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The Host runs inside this directory, so its name must not reveal the evaluation. */
export const hostRunRootPrefix = 'workspace-';

/** Path for a fresh disposable Host run root; the caller creates it. */
export function hostRunRoot(): string {
  return join(tmpdir(), `${hostRunRootPrefix}${randomUUID()}`);
}
