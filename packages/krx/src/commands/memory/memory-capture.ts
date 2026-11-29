import {
  type CapturePipelineInput,
  type CapturePipelineResult,
  runCapturePipeline,
} from '../../lib/memory/capture/capture-pipeline.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import type { Io, Runtime } from '../../types.js';

/**
 * Fixed capture path entry: discovery → eligibility → typed writer/proposal →
 * check → bounded event. Self-reported fields in the payload stay audit-only.
 */
export function memoryCapture(
  runtime: Runtime,
  scope: string,
  input: CapturePipelineInput,
  io: Io = console,
  { json = false }: { json?: boolean } = {},
): CapturePipelineResult {
  assertNoHighConfidenceSecret([scope], 'Memory capture request');
  const result = runCapturePipeline(runtime, scope, input);
  if (json) io.log(JSON.stringify(result, null, 2));
  else {
    io.log(`capture ${result.runId}: ${result.candidates.length} candidate(s)`);
    for (const candidate of result.candidates) {
      io.log(`${candidate.outcome} ${candidate.kind}: ${candidate.reasonCode}`);
    }
    if (!result.eventsPersisted) io.log('capture-diagnostics-unavailable');
  }
  return result;
}
