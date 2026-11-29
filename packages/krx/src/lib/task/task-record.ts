import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import taskSchema from '../../../../../template/skills/krx-harness/assets/schemas/task.schema.json' with {
  type: 'json',
};
import type { TaskRecord } from '../../types.js';
import { compileJsonSchema, schemaErrorsText } from '../schema/assert-json-schema.js';

const validateTaskSchema = compileJsonSchema(taskSchema);

const taskSchemaVersion = 4;

/**
 * Validates a schemaVersion 4 task ledger. Every older ledger (v1/v2/v3) is
 * rejected with the stable unsupported-schema contract: no migration, no
 * conversion, no legacy evidence fallback, and the old file stays untouched.
 */
export function normalizeTaskRecord(value: unknown, path: string): TaskRecord {
  const foundVersion =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>).schemaVersion
      : undefined;
  if (foundVersion !== taskSchemaVersion) {
    throw new UnsupportedSchemaError(
      'Task ledger',
      foundVersion,
      taskSchemaVersion,
      'Keep the old ledger untouched; recreate the task with the current schema 4 task writers.',
    );
  }
  if (!validateTaskSchema(value)) {
    throw new Error(`Invalid task schema ${path}: ${schemaErrorsText(validateTaskSchema)}`);
  }
  const task = value as TaskRecord;
  const criterionIds = new Set<string>();
  for (const criterion of task.acceptance) {
    if (criterionIds.has(criterion.id)) {
      throw new Error(
        `Invalid task schema ${path}: duplicate acceptance criterion id: ${criterion.id}`,
      );
    }
    criterionIds.add(criterion.id);
  }
  if (task.blockedBy.includes(task.id)) {
    throw new Error(`Invalid task schema ${path}: task dependency is self-referential: ${task.id}`);
  }
  return task;
}
