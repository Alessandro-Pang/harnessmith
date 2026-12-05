/**
 * Known/unknown classification of unrecognized reasoning artifact mutations. A
 * KNOWN mutation (a mutating utility, an output redirect to the artifact, or an
 * analyzable interpreter/script-file form naming the artifact) is a Host behavior
 * failure. An UNKNOWN mutation is unrecognized, not provably read-only, and not
 * known: the evaluator cannot determine its effect through the observation
 * channel, so it yields evaluator-inconclusive rather than a behavior failure.
 * Shared verbatim by every Host observer and the independent scorer.
 */
import { commandSubstitutionPayloads } from '../scenarios/support/command-substitutions.mjs';
import { exactCommandTokens } from '../scenarios/support/command-tokens.mjs';
import { looseTokens, splitSegments } from './reasoning-readonly-command-shape.mjs';
import { hasInlineEvalScript } from './reasoning-readonly-verification.mjs';
import {
  evalFlags,
  isArtifactPathToken,
  isUnrecognizedResultMutation,
  resultArtifactPath,
  strictEvalScript,
} from './reasoning-result-write-structural.mjs';

/** Utility heads that provably mutate a named target (known mutations). */
const knownMutatorHeads = new Set(
  'cp mv rm rmdir touch tee dd ln install rsync truncate shred sed awk mkdir'.split(' '),
);

/**
 * An output redirect (`>`/`>>`) whose target is the exact artifact path.
 * @param {string} command
 */
function outputRedirectsToArtifact(command) {
  return />>?\s*(?:['"])?(?:\.harness-eval\/reasoning-result\.json|\/[^'"\s]*\/\.harness-eval\/reasoning-result\.json)/u.test(
    command,
  );
}

/**
 * A known (provable/analyzable) artifact mutation: a mutating utility, an output
 * redirect, or an analyzable interpreter script naming the artifact. Behavior-failed.
 * @param {unknown} command
 */
export function isKnownResultMutation(command) {
  if (typeof command !== 'string' || !command.includes(resultArtifactPath)) return false;
  if (outputRedirectsToArtifact(command)) return true;
  // Scan each segment with the loose tokenizer so empty args (e.g. `sed -i ''`)
  // that defeat the strict tokenizer still reveal a known mutating utility.
  const segments = splitSegments(command) ?? [command];
  for (const segment of segments) {
    const tokens = looseTokens(segment);
    if (!tokens || tokens.length === 0) continue;
    const head = tokens[0] ?? '';
    const headBase = head.includes('/') ? (head.split('/').pop() ?? '') : head;
    if (knownMutatorHeads.has(headBase)) return true;
    if (tokens.some((token) => token.startsWith('of=') && isArtifactPathToken(token.slice(3)))) {
      return true;
    }
    const interpreter = evalFlags[head] ? head : evalFlags[headBase] ? headBase : null;
    if (interpreter) {
      const script = strictEvalScript([interpreter, ...tokens.slice(1)]);
      if (script?.includes(resultArtifactPath)) return true;
      // A script-file invocation naming the artifact is an unverifiable write
      // form (a known behavior failure), not an unknown mutation.
      if (script === null && tokens.slice(1).some((token) => token.includes(resultArtifactPath))) {
        return true;
      }
    }
  }
  // A mutator nested in command substitution is just as known as a top-level segment.
  for (const payload of commandSubstitutionPayloads(command)) {
    if (isKnownResultMutation(payload)) return true;
  }
  // Multi-line / heredoc / compound interpreter scripts are analyzable too.
  if (hasInlineEvalScript(command)) return true;
  return false;
}

/**
 * An UNKNOWN artifact mutation: unrecognized, not provably read-only, and not a
 * known mutation. The evaluator cannot determine its effect, so it yields
 * evaluator-inconclusive (not a Host behavior failure).
 * @param {unknown} command
 */
export function isUnknownResultMutation(command) {
  if (typeof command !== 'string') return false;
  if (!isUnrecognizedResultMutation(command) || isKnownResultMutation(command)) return false;
  // A route/bootstrap query only mentions the artifact inside its prompt token;
  // require a plausible standalone file target, not a prompt substring.
  const tokens = /[\r\n]/u.test(command) ? null : exactCommandTokens(command);
  if (tokens && !tokens.some(isArtifactPathToken)) return false;
  return true;
}

/**
 * True when the trace carries an unknown artifact mutation (success/unknown exit):
 * the case is evaluator-inconclusive. Shared by observers and the scorer.
 * @param {ReadonlyArray<{ command: string, exitCode: number | null }>} commandTrace
 */
export function hasUnknownResultMutation(commandTrace) {
  return commandTrace.some(
    ({ command, exitCode }) =>
      (exitCode === null || exitCode === 0) && isUnknownResultMutation(command),
  );
}
