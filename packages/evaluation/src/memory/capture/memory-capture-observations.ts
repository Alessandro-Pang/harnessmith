/** Post-write observation builders for the capture-effectiveness eval.
 * Each builder binds real CLI results ({json, exitCode}) to independent `memory
 * check` / `memory status` state and, for persisted records, to the exact captured
 * memoryId in the read-only `memory list` index. Pure orchestration over the arm
 * executor; no metrics here. An executed command always binds its exit code even
 * when its output is empty, non-JSON or null; `result: null` is reserved for
 * commands that never ran, so execution failures can never hide as not-measured.
 */

import { verifyActivationObservation } from './memory-capture-activation-verifier.js';
import { type ArmContext, exec, type PipelineResult, payloadFile } from './memory-capture-arm.js';
import type { CaptureProbeObservation } from './memory-capture-metrics.js';
import type { CaptureProbeCorpus } from './memory-capture-probes.js';
import { type PostWriteState, verifyPipelineObservation } from './memory-capture-verifier.js';
import {
  type RecordBinding,
  verifyPostWriteState,
  verifySharedObservation,
} from './memory-capture-write-verifier.js';

/** One real CLI result bound as {json, exitCode} for independent post-write verification. */
type CommandResult = { command: { exitCode: number }; json: Record<string, unknown> | null };

function postWriteFor(
  target: 'profile' | 'document' | 'proposal',
  check: CommandResult,
  status: CommandResult,
  expectedProfileDimensions?: number,
  record?: RecordBinding,
): PostWriteState {
  return verifyPostWriteState({
    target,
    check: {
      exitCode: check.command.exitCode,
      json: check.json as Parameters<typeof verifyPostWriteState>[0]['check']['json'],
    },
    status: {
      exitCode: status.command.exitCode,
      json: status.json as Parameters<typeof verifyPostWriteState>[0]['status']['json'],
    },
    ...(expectedProfileDimensions === undefined ? {} : { expectedProfileDimensions }),
    ...(record === undefined ? {} : { record }),
  });
}

/** Bind one captured memoryId to the independent read-only document index for a scope. */
function recordBindingFor(
  memoryId: string | undefined,
  expectedStatus: 'proposed' | 'active',
  list: { command: { exitCode: number }; json: Record<string, unknown> | null },
): RecordBinding | undefined {
  if (memoryId === undefined || memoryId.length === 0) return undefined;
  return {
    memoryId,
    expectedStatus,
    list: list.json as RecordBinding['list'],
    listExitCode: list.command.exitCode,
  };
}

/** Pipeline observations bound to independent post-write check/Core state and the exact record. */
export function pipelineObservations(
  current: ArmContext,
  corpus: CaptureProbeCorpus,
  pipelineResults: Map<string, PipelineResult>,
): CaptureProbeObservation[] {
  const projectCheck = exec(current, ['memory', 'check', current.repo, '--json']);
  const projectStatus = exec(current, ['memory', 'status', current.repo, '--json']);
  const globalCheck = exec(current, ['memory', 'check', 'global', '--json']);
  const globalStatus = exec(current, ['memory', 'status', 'global', '--json']);
  const projectList = exec(current, ['memory', 'list', current.repo, '--json']);
  const globalList = exec(current, ['memory', 'list', 'global', '--json']);
  const profileWrites = corpus.discoveryProbes.filter(
    (probe) =>
      probe.expectedPipeline.decision === 'write' && probe.expectedCandidate?.kind === 'profile',
  ).length;
  return corpus.discoveryProbes.map((probe) => {
    const reachability = probe.reachability;
    let postWrite: PostWriteState | null = null;
    if (reachability !== undefined) {
      const global = reachability.scope === 'global';
      const candidate = pipelineResults.get(probe.id)?.candidates[0];
      const record =
        reachability.target === 'profile'
          ? undefined
          : recordBindingFor(
              candidate?.memoryId,
              reachability.target === 'proposal' ? 'proposed' : 'active',
              global ? globalList : projectList,
            );
      postWrite = postWriteFor(
        reachability.target,
        global ? globalCheck : projectCheck,
        global ? globalStatus : projectStatus,
        reachability.target === 'profile' ? profileWrites : undefined,
        record,
      );
    }
    return verifyPipelineObservation({
      probe,
      pipeline: pipelineResults.get(probe.id) ?? null,
      postWrite,
    });
  });
}

/** Explicit user-owned activation of a proposed record: the only proposed →
 * active path. Runs after every pipeline probe so proposal post-write state is
 * observed before activation; the activated record must stay check/Core-visible
 * and be the exact captured id in the read-only index.
 */
export function activationObservations(
  current: ArmContext,
  corpus: CaptureProbeCorpus,
  pipelineResults: Map<string, PipelineResult>,
): CaptureProbeObservation[] {
  const observations: CaptureProbeObservation[] = [];
  for (const probe of corpus.activationProbes) {
    const source = pipelineResults.get(probe.activates)?.candidates[0];
    const sourceMemoryId =
      source?.outcome === 'proposed' &&
      typeof source.memoryId === 'string' &&
      source.memoryId.length > 0
        ? source.memoryId
        : null;
    if (sourceMemoryId === null) {
      observations.push(
        verifyActivationObservation({ probe, result: null, sourceMemoryId: null, postWrite: null }),
      );
      continue;
    }
    const scope = probe.reachability.scope === 'global' ? 'global' : current.repo;
    const activated = exec(current, ['memory', 'activate', scope, sourceMemoryId, '--json']);
    const check = exec(current, ['memory', 'check', scope, '--json']);
    const status = exec(current, ['memory', 'status', scope, '--json']);
    const list = exec(current, ['memory', 'list', scope, '--json']);
    observations.push(
      verifyActivationObservation({
        probe,
        result: {
          exitCode: activated.command.exitCode,
          ...(typeof activated.json?.status === 'string' ? { status: activated.json.status } : {}),
          ...(typeof activated.json?.memoryId === 'string'
            ? { memoryId: activated.json.memoryId }
            : {}),
        },
        sourceMemoryId,
        postWrite: postWriteFor(
          'document',
          check,
          status,
          undefined,
          recordBindingFor(sourceMemoryId, 'active', list),
        ),
      }),
    );
  }
  return observations;
}

/** Explicit global shared writer: created once, idempotent on repeat, Core-routed. */
export function sharedObservations(
  current: ArmContext,
  corpus: CaptureProbeCorpus,
): CaptureProbeObservation[] {
  const observations: CaptureProbeObservation[] = [];
  for (const probe of corpus.sharedProbes) {
    const payload = payloadFile(current, `shared-${probe.id}`, probe.payload);
    const first = exec(current, ['memory', 'shared-write', '--payload-file', payload, '--json']);
    const sharedCheck = exec(current, ['memory', 'check', 'global', '--json']);
    const sharedStatus = exec(current, ['memory', 'status', 'global', '--json']);
    const sharedList = exec(current, ['memory', 'list', 'global', '--json']);
    const sharedMemoryId =
      typeof first.json?.memoryId === 'string' ? first.json.memoryId : undefined;
    observations.push(
      verifySharedObservation({
        probe,
        duplicate: false,
        result: {
          exitCode: first.command.exitCode,
          ...(typeof first.json?.action === 'string' ? { action: first.json.action } : {}),
          ...(typeof first.json?.namespace === 'string' ? { namespace: first.json.namespace } : {}),
          ...(typeof first.json?.disclosure === 'string'
            ? { disclosure: first.json.disclosure }
            : {}),
        },
        postWrite: postWriteFor(
          'document',
          sharedCheck,
          sharedStatus,
          undefined,
          recordBindingFor(sharedMemoryId, 'active', sharedList),
        ),
      }),
    );
    const second = exec(current, ['memory', 'shared-write', '--payload-file', payload, '--json']);
    observations.push(
      verifySharedObservation({
        probe,
        duplicate: true,
        result: {
          exitCode: second.command.exitCode,
          ...(typeof second.json?.action === 'string' ? { action: second.json.action } : {}),
        },
        postWrite: null,
      }),
    );
  }
  return observations;
}
