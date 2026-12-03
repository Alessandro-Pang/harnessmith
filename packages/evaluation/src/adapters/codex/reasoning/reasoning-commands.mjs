/**
 * Codex reasoning strict route/bootstrap-evidence contract. The host-neutral
 * candidate identity, the restricted `$(pwd)` project normalization, and the
 * nested-route extraction live in `src/reasoning/reasoning-route-evidence` and
 * are shared verbatim with the independent scorer and the other Host adapters.
 * Shell conjunctions, pipes, redirects, other expansions, comments, echo
 * wrappers, multi-line scripts, and ambient/absolute `node <script>` paths can
 * never impersonate the candidate: the fixture-controlled PATH resolves the
 * bare names to the exact candidate shims.
 */

import { parseReasoningCandidateCommand } from '../../../reasoning/reasoning-route-evidence.js';

/**
 * Strict single-command parse of a candidate Harness CLI reasoning invocation.
 * Only bare `krx`/`kyrbis` followed by `route` or `bootstrap` is accepted; a
 * same-name executable created by the model, an ambient absolute path, or a
 * `node <script>` wrapper never resolves to the fixture candidate.
 * @param {unknown} command
 * @returns {{ subcommand: 'route' | 'bootstrap', args: string[], tokens: string[], projectIsPwd: boolean } | null}
 */
export function parseCodexReasoningCommand(command) {
  return parseReasoningCandidateCommand(command);
}
