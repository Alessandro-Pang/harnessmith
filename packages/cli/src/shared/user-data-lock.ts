import { randomBytes } from 'node:crypto';
import { rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { errorMessage } from '@harnessmith/shared/errors/error-message';
import { lockStaleMilliseconds } from '@harnessmith/shared/locking/stale';
import { userDataCoordinationTargets } from '@harnessmith/shared/locking/user-data-coordination';
import lockfile from 'proper-lockfile';
import { HarnessmithError } from './errors.js';

function handoffPath(target: string, nonce: string): string {
  return `${target}.handoff-${nonce}.json`;
}

export function withUserDataCoordinationLocks<T>(
  roots: string[],
  operation: (handoffTokens: string[]) => T,
): T {
  const targets = userDataCoordinationTargets(roots);
  const locks: Array<{ target: string; release: () => void }> = [];
  const handoffs: string[] = [];
  const tokens: string[] = [];
  let result: T | undefined;
  let operationFailed = false;
  let operationError: unknown;
  try {
    for (const { root, target } of targets) {
      try {
        locks.push({
          target,
          release: lockfile.lockSync(target, {
            realpath: false,
            stale: lockStaleMilliseconds,
            retries: 0,
          }),
        });
      } catch (error) {
        throw new HarnessmithError(
          'OPERATION_LOCKED',
          `Another Harnessmith process is initializing user data at ${root}: ${errorMessage(error)}`,
          4,
          { cause: error },
        );
      }
    }
    for (const { key, target } of targets) {
      const nonce = randomBytes(32).toString('hex');
      const path = handoffPath(target, nonce);
      writeFileSync(
        path,
        `${JSON.stringify({ version: 1, key, nonce, pid: process.pid, createdAt: new Date().toISOString() })}\n`,
        { encoding: 'utf8', flag: 'wx', mode: 0o600 },
      );
      handoffs.push(path);
      tokens.push(`${key}.${nonce}`);
    }
    result = operation(tokens);
  } catch (error) {
    operationFailed = true;
    operationError = error;
  }
  const releaseErrors: unknown[] = [];
  for (const path of handoffs.reverse()) {
    try {
      unlinkSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') releaseErrors.push(error);
    }
  }
  for (const { target } of [...locks].reverse()) {
    try {
      rmdirSync(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        releaseErrors.push(
          new Error(`Could not remove coordination target ${target}: ${errorMessage(error)}`),
        );
      }
    }
  }
  for (const { release } of locks.reverse()) {
    try {
      release();
    } catch (error) {
      releaseErrors.push(error);
    }
  }
  if (operationFailed) {
    if (releaseErrors.length > 0) {
      throw new Error(
        `User-data operation failed and lock release was incomplete: ${errorMessage(operationError)}; releases: ${releaseErrors.map(errorMessage).join('; ')}`,
        { cause: operationError instanceof Error ? operationError : undefined },
      );
    }
    throw operationError;
  }
  if (releaseErrors.length > 0) {
    throw new Error(
      `User-data lock release was incomplete: ${releaseErrors.map(errorMessage).join('; ')}`,
    );
  }
  return result as T;
}
