import { lstatSync, readFileSync, rmdirSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import { lockStaleMilliseconds } from '@harnessmith/shared/locking/stale';
import { userDataCoordinationTargets } from '@harnessmith/shared/locking/user-data-coordination';
import lockfile from 'proper-lockfile';

function handoffPath(target: string, nonce: string): string {
  return `${target}.handoff-${nonce}.json`;
}

function inheritedKeySet(
  targets: ReturnType<typeof userDataCoordinationTargets>,
  tokens: string[],
): Set<string> {
  const inherited = new Set<string>();
  let expectedUid: number | undefined;
  try {
    const uid = userInfo().uid;
    expectedUid = typeof uid === 'number' && uid >= 0 ? uid : undefined;
  } catch {}
  for (const token of tokens) {
    const match = token.match(/^([0-9a-f]{64})\.([0-9a-f]{64})$/);
    if (!match) continue;
    const [, key, nonce] = match;
    if (!key || !nonce) continue;
    const target = targets.find((candidate) => candidate.key === key);
    if (!target) continue;
    const proofPath = handoffPath(target.target, nonce);
    const lockPath = `${target.target}.lock`;
    try {
      const proofStat = lstatSync(proofPath);
      const lockStat = lstatSync(lockPath);
      if (
        !proofStat.isFile() ||
        proofStat.isSymbolicLink() ||
        !lockStat.isDirectory() ||
        lockStat.isSymbolicLink() ||
        (expectedUid !== undefined && statSync(proofPath).uid !== expectedUid)
      ) {
        continue;
      }
      const proof = JSON.parse(readFileSync(proofPath, 'utf8')) as {
        version?: number;
        key?: string;
        nonce?: string;
        pid?: number;
        createdAt?: string;
      };
      const createdAt = Date.parse(proof.createdAt || '');
      if (
        proof.version !== 1 ||
        proof.key !== key ||
        proof.nonce !== nonce ||
        !Number.isInteger(proof.pid) ||
        (proof.pid as number) <= 0 ||
        !Number.isFinite(createdAt) ||
        createdAt < Date.now() - lockStaleMilliseconds ||
        createdAt > Date.now() + 60_000 ||
        (proof.pid !== process.pid && proof.pid !== process.ppid)
      ) {
        continue;
      }
      process.kill(proof.pid as number, 0);
      inherited.add(key);
    } catch {
      // Invalid, stale, or ownerless handoff tokens never bypass the lock.
    }
  }
  return inherited;
}

export function withUserDataCoordinationLocks<T>(
  roots: string[],
  inheritedKeys: string[],
  operation: () => T,
): T {
  const targets = userDataCoordinationTargets(roots);
  const inherited = inheritedKeySet(targets, inheritedKeys);
  const locks: Array<{ target: string; release: () => void }> = [];
  let result: T | undefined;
  let operationFailed = false;
  let operationError: unknown;
  try {
    for (const { root, key, target } of targets) {
      if (inherited.has(key)) continue;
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
        throw new Error(`User data is being initialized by another process: ${root}`, {
          cause: error,
        });
      }
    }
    result = operation();
  } catch (error) {
    operationFailed = true;
    operationError = error;
  }
  const releaseErrors: unknown[] = [];
  for (const { target } of [...locks].reverse()) {
    try {
      rmdirSync(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        releaseErrors.push(
          new Error(`Could not remove coordination target ${target}: ${String(error)}`),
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
        `User-data operation failed and lock release was incomplete: ${String(operationError)}; releases: ${releaseErrors.map(String).join('; ')}`,
        { cause: operationError instanceof Error ? operationError : undefined },
      );
    }
    throw operationError;
  }
  if (releaseErrors.length > 0) {
    throw new Error(
      `User-data lock release was incomplete: ${releaseErrors.map(String).join('; ')}`,
    );
  }
  return result as T;
}
