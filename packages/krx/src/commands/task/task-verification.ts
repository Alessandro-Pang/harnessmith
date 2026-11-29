import { validateMemoryPreflight } from '../../lib/memory/core/memory-preflight.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import {
  assertTaskMutable,
  now,
  taskSummary,
  type VerifyAcceptanceOptions,
} from '../../lib/task/task-model.js';
import { outputTask } from '../../lib/task/task-output.js';
import { projectRoot, readTask, withTaskLock, writeTask } from '../../lib/task/task-store.js';
import { mechanicallyVerifyEvidence } from '../../lib/task/task-verification.js';
import {
  assertVerifyRequestMatchesVerifier,
  verifierExecutionInput,
} from '../../lib/task/task-verifier.js';
import { assertAcceptanceEvidenceRole } from '../../lib/workflow/workflow-relations.js';
import type { Io, Runtime, TaskRecord } from '../../types.js';
import { assertTaskIdentity, writableTaskContext } from './task-context.js';

export function verifyAcceptance(
  {
    project = process.cwd(),
    id,
    criterion,
    type,
    command,
    args = [],
    scope = [],
    file,
    timeoutMs,
    json = false,
  }: VerifyAcceptanceOptions = {},
  io: Io = console,
  runtime?: Runtime,
): TaskRecord {
  assertNoHighConfidenceSecret(
    [project, id, criterion, type, command, ...args, ...scope, file],
    'Task verification request',
  );
  if (!id || !criterion) {
    throw new Error('Task and criterion are required: --id <id> --criterion <id>');
  }
  if (type !== undefined && !['command', 'test', 'file', 'diff'].includes(type)) {
    throw new Error(`Invalid mechanical evidence type: ${String(type)}`);
  }
  const root = projectRoot(project);
  const context = writableTaskContext(runtime, root);
  return withTaskLock(
    root,
    id,
    () => {
      const { path, value: task } = readTask(root, id, context.memoryRoot);
      assertTaskIdentity(task, context);
      assertTaskMutable(task);
      const target = task.acceptance.find((item) => item.id === criterion);
      if (!target) throw new Error(`Acceptance criterion does not exist: ${criterion}`);
      const verifier = target.verifier;
      if (!verifier) {
        throw new Error(
          `Acceptance criterion has no pre-bound verifier: ${criterion}; bind it with task accept --verifier before verifying`,
        );
      }
      // Caller-supplied fields may only confirm the pre-bound verifier; any
      // drift is rejected and execution always uses the pre-bound identity.
      assertVerifyRequestMatchesVerifier(verifier, { type, command, args, scope, file });
      if (verifier.kind === 'file') {
        assertAcceptanceEvidenceRole(
          runtime as Runtime,
          root,
          verifier.file,
          context.projectMemoryRoot,
        );
      }
      validateMemoryPreflight(context.memoryRoot, 'task');
      const time = now();
      const result = mechanicallyVerifyEvidence(
        root,
        verifierExecutionInput(verifier, timeoutMs),
        time,
        task.id,
        target.id,
        { workspaceId: task.workspaceId, verifier },
      );
      target.status = result.passed ? 'passed' : 'failed';
      target.evidence.push(result.evidence);
      task.updated = time;
      writeTask(path, task, io, context.memoryRoot);
      outputTask(taskSummary(task, result.snapshot), json, io);
      if (result.failure) throw new Error(`Task verification failed: ${result.failure}`);
      return task;
    },
    { memoryRoot: context.memoryRoot },
  );
}
