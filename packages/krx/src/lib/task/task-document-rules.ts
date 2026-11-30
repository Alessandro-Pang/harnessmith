import type { Io } from '../../types.js';
import { validateAutopilotDocumentRules } from '../memory/core/rules/memory-autopilot-document-rules.js';
import { validateDocumentPurpose } from '../memory/core/rules/memory-document-purpose.js';
import { validateMarkdownFieldRules } from '../memory/core/rules/memory-markdown-field-rules.js';
import { validateTaskLedgerMemory } from './task-ledger.js';

/**
 * Task work-state Markdown protocol (Task owner). The independent Task root
 * keeps index + working-note documents with their canonical ledger paths; the
 * schema 2 Memory store never reads this format. Task v4 JSON ledgers are
 * validated by the task record owner, not here.
 */
export function validateTaskDocumentRules(
  root: string,
  path: string,
  content: string,
  body: string,
  metadata: Map<string, unknown>,
  io: Io,
): number {
  let failures = validateMarkdownFieldRules(root, path, metadata, io);
  failures += validateTaskLedgerMemory(root, path, metadata, io);
  failures += validateAutopilotDocumentRules(root, path, content, body, metadata, 'task', io);
  for (const diagnostic of validateDocumentPurpose(metadata)) {
    io.error(
      `${diagnostic.severity === 'warning' ? 'WARNING ' : ''}Memory document purpose ${diagnostic.code}: ${path}`,
    );
    if (diagnostic.severity === 'error') failures += 1;
  }
  return failures;
}
