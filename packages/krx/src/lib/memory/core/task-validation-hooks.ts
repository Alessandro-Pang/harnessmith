import type { Io } from '../../../types.js';

/**
 * Dependency-inversion contract for the Task work-state protocol. The Memory
 * validation engine defines and receives these hooks but never imports the
 * Task owner; the Task owner supplies the implementation when a `task` root
 * is validated or written. Without hooks a `task` root fails closed — the
 * schema 2 Memory engine must not silently accept Task protocol documents.
 */
export interface TaskValidationHooks {
  /** Task work-state Markdown document gate owned by the Task protocol. */
  validateDocument(
    root: string,
    path: string,
    content: string,
    body: string,
    metadata: Map<string, unknown>,
    io: Io,
  ): number;
  /**
   * Canonical Task ledger identity for a document, or undefined when the
   * document is not a canonical ledger. Ledger bodies stay opaque to the
   * Memory reference scanner.
   */
  canonicalLedgerId(root: string, path: string, metadata: Map<string, unknown>): string | undefined;
}
