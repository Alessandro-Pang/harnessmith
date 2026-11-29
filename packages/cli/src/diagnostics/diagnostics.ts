import { KyrbisError } from '../shared/errors.js';
import { packageVersion } from '../shared/package-metadata.js';
import type { Adapter } from '../shared/types.js';
import {
  collectDiagnosticAdapter,
  type DiagnosticFailure,
  diagnosticsCommandTimeoutMs,
  diagnosticsMaxCommandBytes,
} from './diagnostics-runtime.js';

/**
 * Hard fanout cap; must stay aligned with diagnostics-report.schema.json adapters maxItems
 * and budget.maxAdapters maximum. Sized above the full registered set (48 default adapters
 * plus 2 explicit specials) so `--agent all` fits one bounded report; anything larger still
 * fails closed. Per-command byte/time budgets and the failures cap stay unchanged.
 */
export const diagnosticsMaxAdapters = 64;
/** Must stay aligned with diagnostics-report.schema.json failures maxItems. */
export const diagnosticsMaxFailures = 20;

export function createDiagnosticsReport(
  adapters: Adapter[],
  {
    env = process.env,
    project = process.cwd(),
  }: { env?: NodeJS.ProcessEnv; project?: string } = {},
) {
  if (adapters.length > diagnosticsMaxAdapters) {
    throw new KyrbisError(
      'CLI_USAGE',
      `Diagnostics supports at most ${diagnosticsMaxAdapters} adapters per report`,
      2,
    );
  }
  const failures: DiagnosticFailure[] = [];
  const collected = adapters.map((adapter) =>
    collectDiagnosticAdapter(adapter, env, project, failures),
  );
  // The schema caps the failures list; dropping overflow must stay explicit, never silent.
  const failuresTruncated = failures.length > diagnosticsMaxFailures;
  const reportedFailures = failuresTruncated ? failures.slice(0, diagnosticsMaxFailures) : failures;
  const truncated = collected.some((adapter) => adapter.truncated) || failuresTruncated;
  const adaptersReport = collected.map(({ truncated: _truncated, ...adapter }) => ({
    ...adapter,
    subsystems: [
      ...adapter.subsystems,
      {
        id: 'host',
        status: 'inconclusive' as const,
        reasonCode: 'REAL_HOST_NOT_OBSERVED',
        artifactDigest: null,
      },
    ],
  }));
  return {
    version: 1,
    command: 'diagnostics' as const,
    collectionResult:
      failures.length === 0
        ? ('complete' as const)
        : adapters.length > 0
          ? ('partial' as const)
          : ('inconclusive' as const),
    privacy: { uploaded: false, persisted: false, previewOnly: true },
    budget: {
      maxAdapters: diagnosticsMaxAdapters,
      maxCommandBytes: diagnosticsMaxCommandBytes,
      timeoutMs: diagnosticsCommandTimeoutMs,
      truncated,
    },
    package: { version: packageVersion },
    adapters: adaptersReport,
    failures: reportedFailures,
    verification: ['kyrbis diagnostics --agent <agent> --json', 'krx health --json'],
  };
}
