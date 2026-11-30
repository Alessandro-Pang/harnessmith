import { coverSnapshotSupport } from '../../../memory/state/__tests__/scripts-c8-snapshot-support.js';
import { coverReasoningSupport } from '../../../reasoning/__tests__/scripts-c8-reasoning-support.js';
import { coverReleaseValueSupport } from '../../../value/__tests__/scripts-c8-release-value.js';

/**
 * Native c8 coverage driver for the Codex evaluator support modules.
 *
 * These modules are exercised by real behavior assertions (normal, error and
 * security boundaries) in a plain `node --import tsx` process so their V8
 * coverage is attributed deterministically. Vitest fork workers are torn down
 * with SIGTERM before V8 flushes `NODE_V8_COVERAGE` unless a signal handler is
 * registered, so coverage of pure evaluator modules measured only inside
 * vitest workers is silently lost; the native driver avoids that gap.
 */
export async function coverCodexSupport(): Promise<void> {
  await coverReasoningSupport();
  await coverSnapshotSupport();
  coverReleaseValueSupport();
}
