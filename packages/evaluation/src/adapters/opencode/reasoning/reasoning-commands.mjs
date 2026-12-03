/**
 * OpenCode reasoning strict command-evidence contract. The host-neutral
 * candidate identity, the restricted `$(pwd)` project normalization, and the
 * nested-route extraction live in `src/reasoning/reasoning-route-evidence` and
 * are shared verbatim with the independent scorer and the other Host adapters.
 * Shell conjunctions, pipes, redirects, other expansions, comments, echo
 * wrappers, multi-line scripts, and absolute/relative executable paths can
 * never impersonate a real candidate invocation: the fixture-controlled PATH
 * resolves the bare names to the exact candidate shims.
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
export function parseHarnessReasoningCommand(command) {
  return parseReasoningCandidateCommand(command);
}

// The host-neutral section-read and result-write contracts live in
// `src/reasoning`; the historical export paths stay valid for existing
// consumers and are shared verbatim with the other Host adapters.
export {
  canonicalSectionReadIndex,
  isCanonicalSectionRead,
  sectionGrepReaderPath,
  sectionReaderPath,
} from '../../../reasoning/reasoning-section-read.mjs';
export { isReasoningResultWrite } from './reasoning-result-write.mjs';
