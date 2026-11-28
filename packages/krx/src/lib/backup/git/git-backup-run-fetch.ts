import type { Runtime } from '../../../types.js';
import { readProjectIdentity } from '../../memory/project/project-binding.js';
import { backupGit } from './git-backup-command.js';
import {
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
) {
  const remoteCommit = backupGit(
    ['ls-remote', '--refs', state.remoteUrl, ref],
    deadline,
    runtime.env,
    hooksPath,
  )
    .split(/\s+/)
    .at(0);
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
  return { remoteCommit, current: remoteManifest(checkout) };
}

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
) {
  // The remote bundle must still describe this project's identity, not only
  // the same source content; a foreign or drifted manifest.project is rebuilt.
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
  const next = successfulState(
    runtime,
    state,
    runId,
    current.sourceDigest,
    current.bundleDigest,
    ref,
    remoteCommit as string,
  );
  return runResult('unchanged', next, ref, current.sourceDigest);
}
