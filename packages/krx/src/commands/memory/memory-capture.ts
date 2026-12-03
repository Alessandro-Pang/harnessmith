import {
  type CapturePipelineInput,
  type CapturePipelineResult,
  runCapturePipeline,
} from '../../lib/memory/capture/capture-pipeline.js';
import { parseMemoryScope } from '../../lib/memory/project/memory-scope.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import type { Io, Runtime } from '../../types.js';

/**
 * Fixed capture path entry: discovery → eligibility → typed writer/proposal →
 * check → bounded event. Self-reported fields in the payload stay audit-only.
 * Invalid scope forms (conflicting flags, literal `project`) fail closed as
 * CLI_USAGE before any candidate runs.
 */
export function memoryCapture(
  runtime: Runtime,
  scope: string | undefined,
  input: CapturePipelineInput,
  io: Io = console,
  {
    json = false,
    global: globalFlag,
    project,
  }: { json?: boolean; global?: boolean; project?: string } = {},
): CapturePipelineResult {
  assertNoHighConfidenceSecret([scope], 'Memory capture request');
  const scopeOptions = {
    ...(globalFlag === undefined ? {} : { global: globalFlag }),
    ...(project === undefined ? {} : { project }),
  };
  parseMemoryScope(scope, scopeOptions, 'krx memory capture');
  const result = runCapturePipeline(runtime, scope, input, scopeOptions);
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
