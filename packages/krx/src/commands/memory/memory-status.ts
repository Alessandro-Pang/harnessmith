import { type MemoryStatusReport, memoryStatus } from '../../lib/memory/capture/capture-status.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import type { Io, Runtime } from '../../types.js';

/** Read-only capture/storage status; works even when the Memory DB is broken. */
export function memoryStatusCommand(
  runtime: Runtime,
  scope = '.',
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): MemoryStatusReport {
  assertNoHighConfidenceSecret([scope], 'Memory status request');
  const report = memoryStatus(runtime, scope);
  if (json) io.log(JSON.stringify(report, null, 2));
  else {
    io.log(`Memory status: ${report.storageState}`);
    io.log(
      `Capture window: ${report.discoveryRuns} run(s), ${report.candidatesDiscovered} discovered, ` +
        `${report.candidatesWritten} written, ${report.candidatesProposed} proposed, ` +
        `${report.candidatesSkipped} skipped, ${report.candidatesFailed} failed`,
    );
    io.log(
      `Profile: ${report.profileCapacity.used}/${report.profileCapacity.limit}; ` +
        `Core reachable: ${report.coreReachable.reachable}/${report.coreReachable.active}`,
    );
  }
  return report;
}
