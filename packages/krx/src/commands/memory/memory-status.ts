import { type MemoryStatusReport, memoryStatus } from '../../lib/memory/capture/capture-status.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import type { Io, Runtime } from '../../types.js';

/**
 * Read-only capture/storage status; works even when the Memory DB is broken.
 * Invalid scope input fails closed as CLI_USAGE. A resolved-but-unhealthy state
 * is reported with `valid:false` and diagnostics and exits non-zero; it is never
 * masked as an empty `root:''` uninitialized success.
 */
export function memoryStatusCommand(
  runtime: Runtime,
  scope?: string,
  io: Io = console,
  {
    json = false,
    global: globalFlag,
    project,
  }: { json?: boolean; global?: boolean; project?: string } = {},
): MemoryStatusReport | number {
  assertNoHighConfidenceSecret([scope], 'Memory status request');
  const report = memoryStatus(runtime, scope, {
    ...(globalFlag === undefined ? {} : { global: globalFlag }),
    ...(project === undefined ? {} : { project }),
  });
  if (json) io.log(JSON.stringify(report, null, 2));
  else {
    io.log(
      `Memory status: ${report.storageState} (scope ${report.scope.kind}, valid ${report.valid})`,
    );
    io.log(
      `Capture window: ${report.discoveryRuns} run(s), ${report.candidatesDiscovered} discovered, ` +
        `${report.candidatesWritten} written, ${report.candidatesProposed} proposed, ` +
        `${report.candidatesSkipped} skipped, ${report.candidatesFailed} failed`,
    );
    io.log(
      `Profile: ${report.profileCapacity.used}/${report.profileCapacity.limit}; ` +
        `Core reachable: ${report.coreReachable.reachable}/${report.coreReachable.active}`,
    );
    for (const diagnostic of report.diagnostics) {
      io.log(
        `DIAGNOSTIC ${diagnostic.reasonCode}: ${diagnostic.message}` +
          (diagnostic.nextAction ? ` -> ${diagnostic.nextAction}` : ''),
      );
    }
  }
  return report.valid ? report : 1;
}
