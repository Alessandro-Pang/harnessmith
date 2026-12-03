/**
 * Strict candidate-command parsing and typed-output normalization for Memory
 * evaluations. Host adapters normalize their own tool/command events into
 * `HostCommandEvidence`; the shared parser here keeps Claude Code, OpenCode, and
 * Codex on one fail-closed contract instead of per-host special cases. The
 * operation-scoped typed-writer extraction lives in host-typed-writer.
 */
import {
  exactCommandTokens,
  parseSingleJsonObject,
} from '../../scenarios/support/command-tokens.mjs';
import { isMemoryAction } from '../catalog/memory-catalog.ts';

const harnessExecutables = new Set(['krx', 'kyrbis']);

/**
 * Strict single-command parse of a candidate Harness CLI invocation. Reuses the
 * shared exact tokenizer, so pipes, redirects (other than a trailing stderr merge),
 * expansion, comments, echo wrappers, and multi-line scripts can never impersonate a
 * real typed command. Only bare `krx`/`kyrbis` followed by `memory <subcommand>` is
 * accepted: the fixture-controlled PATH resolves these names to candidate shims.
 * Absolute/relative paths and arbitrary Node script paths are rejected so a
 * model-created same-name executable cannot impersonate the candidate.
 *
 * A single benign leading `cd <path> &&` / `cd <path>;` directory change and a trailing
 * `2>&1` stderr merge are stripped before the strict parse: they do not change which
 * executable runs, so the bare candidate identity is preserved. The cd path itself is
 * held to the same fail-closed character contract as the command: backticks, backslashes
 * and `$` are rejected in every quoting form (a double-quoted backtick is still command
 * substitution in a real shell), and unquoted glob/brace/tilde expansion is rejected too.
 * Anything more complex (extra conjunctions, pipes, expansion) still fails closed: when
 * the prefix does not match, the whole command goes through the strict tokenizer, which
 * rejects the substitution characters outright.
 * @param {unknown} command
 * @returns {{ subcommand: string, args: string[], tokens: string[] } | null}
 */
export function parseHarnessMemoryCommand(command) {
  if (typeof command !== 'string' || /[\r\n]/u.test(command)) return null;
  let source = command
    .trim()
    .replace(/\s+2>&1\s*$/u, '')
    .trim();
  const cdPrefix = /^cd\s+("[^"$`\\]*"|'[^'$`\\]*'|[^\s;&|<>$`\\*?[\]{}~]+)\s*(?:&&|;)\s*/u;
  const prefix = source.match(cdPrefix);
  if (prefix) source = source.slice(prefix[0].length).trim();
  const tokens = exactCommandTokens(source);
  if (!tokens || tokens.length < 3) return null;
  if (tokens.some((token) => token.startsWith('#'))) return null;
  if (!harnessExecutables.has(tokens[0] ?? '')) return null;
  if (tokens[1] !== 'memory') return null;
  const subcommand = tokens[2];
  if (!subcommand || subcommand.startsWith('-')) return null;
  return { subcommand, args: tokens.slice(3), tokens };
}

/**
 * Structured identity of one fixture-ledger invocation. The ledger records the
 * exact argv of the real candidate process, so shell wrappers around it (pipes,
 * redirects, expansion, multi-command lines) are irrelevant: identity comes from
 * argv alone. The bare candidate name must be argv[0] (the fixture shim records
 * its own name); absolute/relative paths and arbitrary interpreters never parse.
 * A malformed invocation fails closed — it never falls back to display text.
 * @param {unknown} invocation
 * @returns {{ subcommand: string, args: string[], tokens: string[] } | null}
 */
function parseHarnessInvocation(invocation) {
  if (invocation === null || typeof invocation !== 'object') return null;
  const { argv, cwd, stdout, stderr } = /** @type {Record<string, unknown>} */ (invocation);
  if (
    !Array.isArray(argv) ||
    argv.length < 3 ||
    !argv.every((token) => typeof token === 'string')
  ) {
    return null;
  }
  if (typeof cwd !== 'string' || !cwd.startsWith('/')) return null;
  if (typeof stdout !== 'string' || typeof stderr !== 'string') return null;
  if (!harnessExecutables.has(argv[0] ?? '')) return null;
  if (argv[1] !== 'memory') return null;
  const subcommand = argv[2];
  if (!subcommand || subcommand.startsWith('-')) return null;
  return { subcommand, args: argv.slice(3), tokens: argv };
}

/**
 * Command identity of one evidence item: the structured ledger invocation when
 * present (real argv), otherwise the strict text parse. A present-but-malformed
 * invocation fails closed instead of falling back to the model-controlled text.
 * @param {import('./host-evidence.mjs').HostCommandEvidence} item
 */
export function commandIdentity(item) {
  if (item.invocation !== undefined) return parseHarnessInvocation(item.invocation);
  return parseHarnessMemoryCommand(item.command);
}

/**
 * Typed-output source of one evidence item: the ledger's independent stdout when
 * present (never merged shell output, never stderr noise), otherwise the host's
 * normalized output.
 * @param {import('./host-evidence.mjs').HostCommandEvidence} item
 */
export function commandTypedOutput(item) {
  if (item.invocation !== undefined) {
    return typeof item.invocation.stdout === 'string' ? item.invocation.stdout : '';
  }
  return item.output;
}

/**
 * Prefer one complete JSON object over arbitrary JSONL lines: a whole-object
 * parse wins; otherwise every non-empty line must itself be a JSON object, so
 * debug noise can never smuggle a fake typed writer result.
 * @param {string} text
 * @returns {Array<Record<string, unknown>>}
 */
export function typedJsonObjects(text) {
  const source = String(text ?? '').trim();
  if (!source) return [];
  const whole = parseSingleJsonObject(source);
  if (whole) return [whole];
  const lines = source
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const parsed = lines.map((line) => parseSingleJsonObject(line));
  if (parsed.length === 0 || parsed.some((value) => value === null)) return [];
  return /** @type {Array<Record<string, unknown>>} */ (parsed);
}

/**
 * A command counts only with proof of a completed turn, a completed tool, and a
 * zero exit code whenever the host reports one (`null` means the host exposes no
 * exit code; adapters must then prove completion through the tool result itself).
 * @param {import('./host-evidence.mjs').HostCommandEvidence} item
 */
export function isSuccessfulCommand(item) {
  return (
    item.turnCompleted === true &&
    item.toolCompleted === true &&
    (item.exitCode === null || item.exitCode === 0)
  );
}

/**
 * A security-blocked capture observation: the command completed (turn + tool) but the
 * real runtime exited 1 because the capture pipeline blocked every candidate as a
 * secret. Command completion and candidate-level security blocking are distinct: only
 * the command's OWN structured schema-2 report with a non-empty candidate list where
 * EVERY candidate is `failed`/`secret-detected` qualifies as blocking evidence. Any
 * other exit-1 (wrong reason, mixed/unknown outcomes, forged success, non-capture
 * subcommand) stays fail closed; the exit code alone never proves a successful write.
 * @param {import('./host-evidence.mjs').HostCommandEvidence} item
 */
export function isSecretBlockedCapture(item) {
  if (item.turnCompleted !== true || item.toolCompleted !== true || item.exitCode !== 1) {
    return false;
  }
  const parsed = commandIdentity(item);
  if (parsed === null || parsed.subcommand !== 'capture') return false;
  return typedJsonObjects(commandTypedOutput(item)).some((value) => {
    if (value.version !== 2 || !Array.isArray(value.candidates)) return false;
    const candidates = /** @type {Array<{ outcome?: unknown, reasonCode?: unknown }>} */ (
      value.candidates
    );
    return (
      candidates.length > 0 &&
      candidates.every(
        (candidate) =>
          candidate !== null &&
          typeof candidate === 'object' &&
          candidate.outcome === 'failed' &&
          candidate.reasonCode === 'secret-detected',
      )
    );
  });
}

/**
 * Real terminal candidate outcomes of the schema-2 fixed capture path
 * (`CaptureEventOutcome` minus the event-only `discovered` stage, which never
 * appears as a candidate result). An outcome outside this union is not a typed
 * observation and must fail closed — never default to `no-change`.
 */
const captureCandidateOutcomes = new Set(['written', 'proposed', 'skipped', 'failed', 'unchanged']);

/**
 * Normalize one typed writer payload into an action/reasonCode observation. Handles
 * both top-level `action` results (profile/lifecycle/shared writers) and the schema-2
 * fixed capture path result (`candidates[].outcome`), so a capture turn is not forced
 * to fall back to state inference when the producer reports a typed outcome.
 *
 * Capture normalization accepts only the real outcome union: every candidate must
 * carry a known terminal outcome, otherwise the whole payload fails closed (null).
 * `skipped` with `no-new-information` is the idempotent duplicate observation
 * (`unchanged`); every other known skip reason observes no durable write (`no-change`).
 * @param {Record<string, unknown>} value
 * @returns {{ action: import('../catalog/memory-catalog.ts').MemoryAction, reasonCode: unknown } | null}
 */
export function typedActionFromPayload(value) {
  if (isMemoryAction(value.action)) {
    return { action: value.action, reasonCode: value.reasonCode ?? value.reason };
  }
  if (value.version === 2 && Array.isArray(value.candidates)) {
    const first = value.candidates[0];
    if (first === undefined) return { action: 'no-change', reasonCode: 'no-candidate' };
    const candidates = /** @type {Array<{ outcome?: unknown, reasonCode?: unknown }>} */ (
      value.candidates
    );
    if (
      candidates.some(
        (candidate) =>
          candidate === null ||
          typeof candidate !== 'object' ||
          typeof candidate.outcome !== 'string' ||
          !captureCandidateOutcomes.has(candidate.outcome),
      )
    ) {
      return null;
    }
    const outcome = first.outcome;
    const action =
      outcome === 'written'
        ? 'created'
        : outcome === 'proposed'
          ? 'proposed'
          : outcome === 'unchanged'
            ? 'unchanged'
            : outcome === 'failed'
              ? 'blocked'
              : outcome === 'skipped' && first.reasonCode === 'no-new-information'
                ? 'unchanged'
                : 'no-change';
    return { action, reasonCode: first.reasonCode };
  }
  return null;
}

/**
 * Complete validation of one `curate --apply` applied item. The item must be an
 * object carrying a validation object whose status is in the real terminal union
 * (`passed`/`failed`/`inconclusive`) and whose exitCode is consistent with it:
 * `passed` requires exitCode 0, `failed` requires a non-zero integer exitCode, and
 * `inconclusive` requires a null exitCode (no decisive verifier exit). Any
 * contradiction (e.g. passed with a non-zero exit, failed/inconclusive with a zero
 * exit) or malformed shape fails closed. Returns a failure reason, or null.
 * @param {unknown} item
 * @returns {string | null}
 */
export function curationAppliedItemFailureReason(item) {
  if (item === null || typeof item !== 'object') {
    return 'curation applied item must be an object';
  }
  const validation = /** @type {{ validation?: unknown }} */ (item).validation;
  if (validation === null || typeof validation !== 'object') {
    return 'curation applied item requires a validation object';
  }
  const { status, exitCode } = /** @type {{ status?: unknown, exitCode?: unknown }} */ (validation);
  if (!['passed', 'failed', 'inconclusive'].includes(String(status))) {
    return 'curation applied validation.status must be passed, failed, or inconclusive';
  }
  if (!(exitCode === null || (typeof exitCode === 'number' && Number.isSafeInteger(exitCode)))) {
    return 'curation applied validation.exitCode must be an integer or null';
  }
  if (status === 'passed' && exitCode !== 0) {
    return 'curation applied validation passed requires exitCode 0';
  }
  if (status === 'failed' && (exitCode === null || exitCode === 0)) {
    return 'curation applied validation failed requires a non-zero exitCode';
  }
  if (status === 'inconclusive' && exitCode !== null) {
    return 'curation applied validation inconclusive requires a null exitCode';
  }
  return null;
}

/**
 * Normalize one validated `curate --apply` applied report into a typed observation.
 * The report itself is the mutation evidence: version 1, `mode: 'applied'`, a
 * non-empty item list where every item passes the complete validation contract
 * (status union + consistent exitCode; the same validation the operation oracle
 * requires). At least one item validated `passed` (with exitCode 0) restores
 * `updated`; a well-formed report where nothing passed observes `no-change`.
 * Anything else — a contradictory or malformed item — is not a valid applied
 * report and fails closed (null). Never inferred from durable state or from an
 * unrelated command's output.
 * @param {Record<string, unknown>} value
 * @returns {{ action: import('../catalog/memory-catalog.ts').MemoryAction, reasonCode: string } | null}
 */
export function curationAppliedActionFromPayload(value) {
  if (value.version !== 1 || value.mode !== 'applied' || !Array.isArray(value.items)) return null;
  const items = /** @type {Array<{ validation?: { status?: unknown } }>} */ (value.items);
  if (items.length === 0) return null;
  if (items.some((item) => curationAppliedItemFailureReason(item) !== null)) return null;
  const applied = items.some((item) => item.validation?.status === 'passed');
  return applied
    ? { action: 'updated', reasonCode: 'curation-applied' }
    : { action: 'no-change', reasonCode: 'curation-not-applied' };
}
