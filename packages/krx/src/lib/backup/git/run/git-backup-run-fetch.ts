import type { Runtime } from '../../../../types.js';
import { readProjectIdentity } from '../../../memory/project/project-binding.js';
import { inspectProjectBackup } from '../../bundle/backup-contract.js';
import { backupGit } from '../git-backup-command.js';
import {
  publicationEntriesFromInspected,
  type RemoteManifestSummary,
  remoteBundleIsValid,
  remoteManifest,
} from './git-backup-run-remote.js';
import { runResult, successfulState } from './git-backup-run-state.js';

export function fetchRemoteState(
  runtime: Runtime,
  state: { remoteUrl: string },
  ref: string,
  checkout: string,
  deadline: number,
  hooksPath: string,
  hooks: { beforeClone?: (commit: string | undefined) => void } = {},
) {
  const remoteCommit = backupGit(
    ['ls-remote', '--refs', state.remoteUrl, ref],
    deadline,
    runtime.env,
    hooksPath,
  )
    .split(/\s+/)
    .at(0);
  // Test seam: the remote ref may advance between ls-remote and the clone.
  hooks.beforeClone?.(remoteCommit);
  backupGit(
    ['clone', '--quiet', '--no-checkout', state.remoteUrl, checkout],
    deadline,
    runtime.env,
    hooksPath,
  );
  if (!remoteCommit) {
    backupGit(
      ['-C', checkout, 'checkout', '--quiet', '--orphan', 'main'],
      deadline,
      runtime.env,
      hooksPath,
    );
    return { remoteCommit, current: undefined };
  }
  backupGit(
    ['-C', checkout, 'checkout', '--quiet', '-B', 'main', `origin/${ref}`],
    deadline,
    runtime.env,
    hooksPath,
  );
  // Re-resolve the actual checked-out HEAD: the ref may have advanced between
  // ls-remote and clone, and the published commit must describe the bundle
  // that was really fetched, never the stale pre-clone resolution.
  const head = backupGit(['-C', checkout, 'rev-parse', 'HEAD'], deadline, runtime.env, hooksPath);
  if (!/^[a-f0-9]{40,64}$/.test(head)) {
    throw new Error('Git backup checkout HEAD is unresolvable; fetch confirmation failed');
  }
  if (head !== remoteCommit) {
    const remoteNow = backupGit(
      ['ls-remote', '--refs', state.remoteUrl, ref],
      deadline,
      runtime.env,
      hooksPath,
    )
      .split(/\s+/)
      .at(0);
    if (remoteNow !== head) {
      throw new Error(
        `Git backup device ref changed during fetch: checked out ${head}, remote now ${String(remoteNow)}`,
      );
    }
  }
  return { remoteCommit: head, current: remoteManifest(checkout) };
}

/**
 * Unchanged remote confirmation: the remote bundle must still describe this
 * project's identity and pass full inspection. Only then are remoteCommit and
 * bundleDigest confirmed and the published base advanced — this is also the
 * fetch-verification path that completes a previous response-lost run.
 */
export function unchangedResult(
  runtime: Runtime,
  state: Parameters<typeof successfulState>[1],
  runId: string,
  current: RemoteManifestSummary | undefined,
  expectedSourceDigest: string,
  ref: string,
  remoteCommit: string | undefined,
  checkout: string,
  validation: string,
  projectRoot: string,
) {
  const identity = readProjectIdentity(runtime.stateRoot, state.projectId);
  const expectedProject = {
    projectId: state.projectId,
    displayName: identity.displayName,
    remoteAliases: identity.remoteAliases,
  };
  if (
    current?.sourceDigest !== expectedSourceDigest ||
    JSON.stringify(current?.project) !== JSON.stringify(expectedProject) ||
    !remoteBundleIsValid(checkout, validation)
  ) {
    return undefined;
  }
  const inspected = inspectProjectBackup(validation);
  const next = successfulState(runtime, state, runId, {
    projectRoot,
    bundleId: current.bundleId,
    sourceDigest: current.sourceDigest,
    bundleDigest: current.bundleDigest,
    ref,
    commit: remoteCommit as string,
    entries: publicationEntriesFromInspected(inspected),
  });
  return runResult('unchanged', next, ref, current.sourceDigest);
}
