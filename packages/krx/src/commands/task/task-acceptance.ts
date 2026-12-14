import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import { captureTaskEvidence } from '../../lib/task/task-evidence.js';
import {
  type AcceptanceOptions,
  assertTaskMutable,
  isAcceptanceStatus,
  now,
  taskSummary,
} from '../../lib/task/task-model.js';
import { outputTask } from '../../lib/task/task-output.js';
import { projectRoot, readTask, withTaskLock, writeTask } from '../../lib/task/task-store.js';
import {
  assertVerifierBindingAcknowledged,
  parseVerifier,
  verifiersEqual,
} from '../../lib/task/task-verifier.js';
import type { Io, Runtime, TaskRecord } from '../../types.js';
import { assertTaskIdentity, writableTaskContext } from './task-context.js';

export function updateAcceptance(
  {
    project = process.cwd(),
    id,
    criterion,
    status,
    evidence = [],
    verifier,
    description,
    acknowledgeVerifier = false,
    json = false,
  }: AcceptanceOptions = {},
  io: Io = console,
  runtime?: Runtime,
): TaskRecord {
  assertNoHighConfidenceSecret(
    [project, id, criterion, status, verifier, description, ...evidence],
    'Task acceptance request',
  );
  if (!id || !criterion) throw new Error('Task requires --id <id> and --criterion <id>');
  if (status !== undefined && !isAcceptanceStatus(status)) {
    throw new Error(`Invalid acceptance status: ${status}`);
  }
  if (status === 'passed') {
    throw new Error(
      'task accept cannot mark acceptance passed; use task verify for mechanical evidence',
    );
  }
  if (
    status === undefined &&
    verifier === undefined &&
    description === undefined &&
    evidence.length === 0
  ) {
    throw new Error(
      'task accept requires --status, --evidence, --verifier or --description to change',
    );
  }
  const root = projectRoot(project);
  const context = writableTaskContext(runtime, root);
  return withTaskLock(
    root,
    id,
    () => {
      const { path, value: task, snapshot } = readTask(root, id, context.memoryRoot);
      assertTaskIdentity(task, context);
      assertTaskMutable(task);
      const target = task.acceptance.find((item) => item.id === criterion);
      if (!target) throw new Error(`Acceptance criterion does not exist: ${criterion}`);
      const time = now();
      // Changing the criterion description or its pre-bound verifier/scope
      // invalidates every older proof: reset to pending and clear evidence.
      let invalidated = false;
      if (description !== undefined) {
        const nextDescription = description.trim();
        if (!nextDescription) throw new Error('Acceptance criterion description must not be empty');
        if (nextDescription !== target.description) {
          target.description = nextDescription;
          invalidated = true;
        }
      }
      if (verifier !== undefined) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(verifier);
        } catch {
          throw new Error('Acceptance verifier must be valid JSON');
        }
        const nextVerifier = parseVerifier(parsed);
        assertVerifierBindingAcknowledged(nextVerifier, acknowledgeVerifier);
        if (!verifiersEqual(nextVerifier, target.verifier)) {
          target.verifier = nextVerifier;
          invalidated = true;
        }
      }
      if (invalidated) {
        target.status = 'pending';
        target.evidence = [];
      }
      const capturedEvidence = captureTaskEvidence(
        evidence,
        snapshot,
        time,
        task.id,
        target.id,
        task.workspaceId,
      );
      if (status !== undefined) target.status = status;
      target.evidence.push(...capturedEvidence);
      task.updated = time;
      writeTask(path, task, io, context.memoryRoot);
      outputTask(taskSummary(task, snapshot), json, io);
      return task;
    },
    { memoryRoot: context.memoryRoot },
  );
}
