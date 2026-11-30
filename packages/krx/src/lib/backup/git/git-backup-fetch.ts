import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Runtime } from '../../../types.js';
import { runGit } from '../../filesystem/git/run-git.js';
import { withMemoryLock } from '../../filesystem/locking/memory-lock.js';
import { backupRegistryRoot } from '../../memory/project/project-registry-files.js';
import type { InspectedBackup } from '../bundle/backup-contract.js';
import { inspectProjectBackup } from '../bundle/backup-contract.js';
import { normalizeRemoteUrl } from './git-backup-store.js';

function git(args: string[], deadline: number, env: NodeJS.ProcessEnv, hooksPath: string): string {
  const result = runGit(
    ['-c', `core.hooksPath=${hooksPath}`, '-c', 'core.autocrlf=false', ...args],
    { deadline, env },
  );
  if (!result.ok) {
    throw result.kind === 'not-repository'
      ? new Error(`Git backup fetch failed: ${result.stderr.toString('utf8').trim()}`)
      : result.error;
  }
  return result.stdout.toString('utf8').trim();
}

/**
 * Materializes one device ref of a Git backup remote into an immutable,
 * inspected cache entry. The remote must be reachable: ref resolution failures
 * propagate and never fall back to stale cache content. The fetch is shallow
 * and limited to the single device ref; FETCH_HEAD is verified against the
 * resolved commit before checkout so a ref advanced mid-fetch can never be
 * published under the wrong cache key. Publication is an atomic rename of a
 * private staging directory. A failure only removes this call's own claims and
 * never a target published by another fetch. An existing cache entry for the
 * resolved commit is reused without re-fetching.
 */
export function materializeGitBackup(
  runtime: Runtime,
  { remoteUrl, deviceId }: { remoteUrl: string; deviceId: string },
  hooks: { beforePublish?: (target: string) => void; beforeFetch?: (commit: string) => void } = {},
): InspectedBackup {
  if (!/^dev_[a-f0-9-]+$/.test(deviceId)) throw new Error('Invalid Git backup device identity');
  const remote = normalizeRemoteUrl(remoteUrl);
  const ref = `devices/${deviceId}/main`;
  const root = join(backupRegistryRoot(runtime.stateRoot), 'fetches');
  const hooksPath = join(root, 'empty-hooks');
  mkdirSync(hooksPath, { recursive: true, mode: 0o700 });
  const deadline = Date.now() + 30_000;
  const commit = git(['ls-remote', '--refs', remote, ref], deadline, runtime.env, hooksPath)
    .split(/\s+/)
    .at(0);
  if (!commit || !/^[a-f0-9]{40,64}$/.test(commit)) {
    throw new Error(`Git backup device ref does not exist: ${ref}`);
  }
  const fetchId = createHash('sha256').update(`${remote}\0${ref}\0${commit}`).digest('hex');
  const target = join(root, fetchId);
  if (existsSync(target)) return inspectProjectBackup(target);
  hooks.beforeFetch?.(commit);
  return withMemoryLock(
    root,
    () => {
      if (existsSync(target)) return inspectProjectBackup(target);
      const staging = join(root, `.work-${randomUUID()}`);
      const publish = join(root, `.publish-${randomUUID()}`);
      let publishedByThisCall = false;
      try {
        mkdirSync(staging, { mode: 0o700 });
        git(['init', '--quiet', staging], deadline, runtime.env, hooksPath);
        git(
          ['-C', staging, 'fetch', '--quiet', '--depth=1', '--no-tags', remote, ref],
          deadline,
          runtime.env,
          hooksPath,
        );
        // Compare full object ids (SHA-1 or SHA-256) without truncation: the
        // ref may have advanced between ls-remote and fetch.
        const fetched = git(
          ['-C', staging, 'rev-parse', 'FETCH_HEAD'],
          deadline,
          runtime.env,
          hooksPath,
        );
        if (fetched !== commit) {
          throw new Error(
            `Git backup device ref changed during fetch: expected ${commit}, fetched ${fetched}`,
          );
        }
        git(
          ['-C', staging, 'checkout', '--quiet', '--detach', 'FETCH_HEAD'],
          deadline,
          runtime.env,
          hooksPath,
        );
        const allowed = new Set(['.git', 'manifest.json', 'resources']);
        for (const entry of readdirSync(staging)) {
          if (!allowed.has(entry)) throw new Error(`Unexpected remote backup entry: ${entry}`);
        }
        mkdirSync(publish, { mode: 0o700 });
        cpSync(join(staging, 'manifest.json'), join(publish, 'manifest.json'));
        cpSync(join(staging, 'resources'), join(publish, 'resources'), { recursive: true });
        hooks.beforePublish?.(target);
        try {
          renameSync(publish, target);
          publishedByThisCall = true;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if ((code === 'EEXIST' || code === 'ENOTEMPTY') && existsSync(target)) {
            return inspectProjectBackup(target);
          }
          throw error;
        }
        return inspectProjectBackup(target);
      } catch (error) {
        if (publishedByThisCall) rmSync(target, { recursive: true, force: true });
        throw error;
      } finally {
        rmSync(staging, { recursive: true, force: true });
        rmSync(publish, { recursive: true, force: true });
      }
    },
    [],
    { directoryMode: 0o700 },
  );
}
