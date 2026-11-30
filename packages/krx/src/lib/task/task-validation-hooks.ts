import type { TaskValidationHooks } from '../memory/core/task-validation-hooks.js';
import { validateTaskDocumentRules } from './task-document-rules.js';
import { canonicalTaskLedgerId } from './task-ledger.js';

/**
 * Task owner implementation of the Memory engine's dependency-inversion
 * contract. The engine never imports the Task owner; these hooks carry the
 * Task work-state Markdown protocol and canonical ledger identity into
 * `task` root validation. The implementations stay in their existing Task
 * owners — this object only wires them, it does not duplicate the protocol.
 */
export const taskValidationHooks: TaskValidationHooks = {
  validateDocument: validateTaskDocumentRules,
  canonicalLedgerId: canonicalTaskLedgerId,
};
