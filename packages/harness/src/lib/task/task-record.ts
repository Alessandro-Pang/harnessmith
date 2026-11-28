import taskSchema from '../../../../../template/skills/agent-harness/assets/schemas/task.schema.json' with {
  type: 'json',
};
import type { TaskRecord } from '../../types.js';
import { compileJsonSchema, schemaErrorsText } from '../schema/assert-json-schema.js';

const validateTaskSchema = compileJsonSchema(taskSchema);

/**
 * Validates a schemaVersion 3 task ledger. Older v1/v2 ledgers and transitional
 * v3 string evidence are rejected outright; there is no migration or legacy
 * evidence fallback.
 */
export function normalizeTaskRecord(value: unknown, path: string): TaskRecord {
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
  return task;
}
