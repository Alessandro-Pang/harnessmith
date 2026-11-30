import { readFileSync } from 'node:fs';
import { atomicWriteMany } from '../../lib/filesystem/files.js';
import { withExclusiveDirectoryLock } from '../../lib/filesystem/locking/exclusive-lock.js';
import { withUserDataCoordinationLocks } from '../../lib/filesystem/locking/user-data-lock.js';
import {
  discoverPackageRelations,
  type RepositoryMap,
  type RepositoryObservationSet,
  type RepositoryVerificationState,
  reconcileRepositoryMap,
  renderRepositoryMap,
  serializeRepositoryMap,
  verifyRepositoryMap,
} from '../../lib/repository-map/repository-map.js';
import {
  assertGeneratedRepositoryMapView,
  readCanonicalRepositoryMap,
  repositoryMapPaths,
  writeRepositoryMapJson,
} from '../../lib/repository-map/repository-map-runtime.js';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Io, Runtime } from '../../types.js';

function writeMapAndView(runtime: Runtime, map: RepositoryMap): void {
  const target = repositoryMapPaths(runtime);
  assertGeneratedRepositoryMapView(target.view);
  withUserDataCoordinationLocks([runtime.personalHome], [], () =>
    withExclusiveDirectoryLock(runtime.personalHome, 'Personal overlay', () =>
      atomicWriteMany([
        { path: target.canonical, content: serializeRepositoryMap(map) },
        { path: target.view, content: renderRepositoryMap(map) },
      ]),
    ),
  );
}

function writeVerifiedMap(
  runtime: Runtime,
  map: RepositoryMap,
  verification: RepositoryVerificationState,
): void {
  const target = repositoryMapPaths(runtime);
  assertGeneratedRepositoryMapView(target.view);
  withUserDataCoordinationLocks([runtime.personalHome, target.state], [], () =>
    withExclusiveDirectoryLock(runtime.personalHome, 'Personal overlay', () =>
      withExclusiveDirectoryLock(target.state, 'Repository map state', () =>
        atomicWriteMany([
          { path: target.canonical, content: serializeRepositoryMap(map) },
          { path: target.view, content: renderRepositoryMap(map) },
          { path: target.verification, content: `${JSON.stringify(verification, null, 2)}\n` },
        ]),
      ),
    ),
  );
}

export function repositoryMapReconcile(
  runtime: Runtime,
  observationsPath: string,
  { apply = false, json = false }: { apply?: boolean; json?: boolean } = {},
  io: Io = console,
): number {
  const observations = JSON.parse(
    readFileSync(observationsPath, 'utf8'),
  ) as RepositoryObservationSet;
  const result = reconcileRepositoryMap(readCanonicalRepositoryMap(runtime), observations, {
    apply,
    trustedExtractors: [],
  });
  if (apply && (result.appliedRepositories.length > 0 || result.appliedRelations.length > 0)) {
    assertRuntimeCanMutate(runtime);
    writeMapAndView(runtime, result.map);
  }
  const report = {
    appliedRepositories: result.appliedRepositories,
    appliedRelations: result.appliedRelations,
    unchangedRepositories: result.unchangedRepositories,
    unchangedRelations: result.unchangedRelations,
    proposals: result.proposals,
  };
  if (json) writeRepositoryMapJson(io, report);
  else {
    io.log(`Applied repositories: ${report.appliedRepositories.length}`);
    io.log(`Applied relations: ${report.appliedRelations.length}`);
    io.log(`Proposals requiring review: ${report.proposals.length}`);
  }
  return 0;
}

export function repositoryMapDiscoverPackages(
  runtime: Runtime,
  { apply = false, json = false }: { apply?: boolean; json?: boolean } = {},
  io: Io = console,
): number {
  const map = readCanonicalRepositoryMap(runtime);
  const discovery = discoverPackageRelations(map, runtime.repositoryRoot);
  const result = reconcileRepositoryMap(map, discovery.observations, {
    apply,
    trustedExtractors: ['harness.package-manifest'],
  });
  if (apply && result.appliedRelations.length > 0) {
    assertRuntimeCanMutate(runtime);
    const verification = verifyRepositoryMap(result.map, runtime.repositoryRoot);
    if (verification.result !== 'passed') {
      throw new Error(
        `Discovered map cannot be applied because source verification failed:\n${verification.misses.join('\n')}`,
      );
    }
    writeVerifiedMap(runtime, result.map, verification);
  }
  const report = {
    appliedRelations: result.appliedRelations,
    unchangedRelations: result.unchangedRelations,
    proposals: result.proposals,
    skipped: discovery.skipped,
  };
  if (json) writeRepositoryMapJson(io, report);
  else {
    io.log(`Discovered package relations: ${discovery.observations.relations.length}`);
    io.log(`Applied package relations: ${report.appliedRelations.length}`);
    for (const skipped of report.skipped) io.log(`  skipped ${skipped}`);
  }
  return 0;
}
