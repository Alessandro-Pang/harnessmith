/**
 * Host-neutral per-turn command evidence for Memory evaluations. Host adapters
 * normalize their own tool/command events into `HostCommandEvidence`; the strict
 * command parser and typed-writer extraction live in host-command-parse, and the
 * independent status-report oracle lives in host-status-evidence, so Claude Code,
 * OpenCode, and Codex share one fail-closed contract instead of per-host special
 * cases. This module keeps the operation-command oracle and the shared surface.
 */

import { reconcileDurableInputActivation } from './host-activation-reconcile.mjs';
import { captureOutcomeFailureReason } from './host-capture-evidence.mjs';
import {
  commandIdentity,
  commandTypedOutput,
  curationAppliedActionFromPayload,
  isSecretBlockedCapture,
  isSuccessfulCommand,
  typedActionFromPayload,
  typedJsonObjects,
} from './host-command-parse.mjs';
import { operationResultPresent } from './host-operation-result.mjs';
import { reconcileProposedCapture } from './host-proposal-reconcile.mjs';
import { projectScopeFlag, scopeInsideRepo } from './host-status-evidence.mjs';
import { operationSubcommands } from './host-typed-writer.mjs';

export {
  commandIdentity,
  commandTypedOutput,
  curationAppliedActionFromPayload,
  curationAppliedItemFailureReason,
  parseHarnessMemoryCommand,
  typedActionFromPayload,
} from './host-command-parse.mjs';
export { reconcileHandoffCreatedUpdate } from './host-handoff-reconcile.mjs';
export { projectScopeFlag, verifyStatusReportEvidence } from './host-status-evidence.mjs';
export { extractTypedWriterOutput } from './host-typed-writer.mjs';

/**
 * One normalized command observation from a host turn. `turn` is the 0-based turn
 * index the host ran the command in; adapters stamp it during normalization so
 * turn-scoped gates (cross-session recall) can attribute evidence to the exact
 * session turn. Legacy evidence without a turn is only accepted by gates that do
 * not require turn attribution.
 *
 * `invocation` is present only for fixture-ledger evidence: the exact argv, cwd,
 * and independent stdout/stderr of the real candidate process. When present it is
 * authoritative — identity and typed output come from it, never from the
 * model-controlled display text/merged output.
 * @typedef {{
 *   command: string,
 *   output: string,
 *   turnCompleted: boolean,
 *   toolCompleted: boolean,
 *   exitCode: number | null,
 *   turn?: number,
 *   invocation?: { argv: string[], cwd: string, stdout: string, stderr: string },
 * }} HostCommandEvidence
 */

/**
 * No-write scenarios whose operation is a pipeline/report/read that must actually
 * run: the outcome (no candidate, unchanged report, empty recall) is only observable
 * through the operation's own typed command. Direct profile writers refraining on an
 * ambiguous/one-shot instruction (`reconcile-profile`, `forget-profile`, ...) are NOT
 * in this set: their correct no-write behavior is to run nothing.
 */
const noWriteCommandOperations = new Set([
  'capture',
  'status',
  'search',
  'profile-list',
  'maintain',
  'repair',
  'curate',
  'discover-candidates',
  'evaluate-capture',
]);

/**
 * Whether a scenario must produce real candidate command evidence (never a read-only
 * no-op or a state-inference fallback). Write/proposed/blocked decisions always require
 * a typed candidate command. A no-write decision requires a command when the operation
 * is an operational pipeline/report/read whose outcome must be observed (`capture`,
 * `status`, `search`, maintenance/curation reports, or an idempotent/report `unchanged`
 * action); pure refraining scenarios (operation `none`, or ambiguous profile refrain)
 * may legitimately pass without a command.
 * @param {{ expectedDecision: string, expectedAction?: string, operation?: string }} scenario
 */
export function memoryOperationRequiresCommand(scenario) {
  if (scenario.expectedDecision !== 'no-write') return true;
  return (
    noWriteCommandOperations.has(scenario.operation ?? '') ||
    scenario.expectedAction === 'unchanged'
  );
}

/** Candidate subcommands per catalog operation live in host-typed-writer (shared
 *  by the operation oracle, the scoped extraction, and the write reconciliation). */

/**
 * Whether one ledger entry addresses the fixture project. Text entries keep the
 * existing contract (no cwd proof is available; never widened). For project-scope
 * fixtures, a ledger entry must run from the fixture checkout (cwd inside the repo)
 * unless its explicit scope — a positional token or the unified `--project <path>`
 * option — is an absolute path inside the repo; a `global` scope never satisfies a
 * project operation. The `--project`/`--project=` option is recognized at any legal
 * position (before or after `--json`) through the shared option-aware parser; a
 * duplicate/missing value, a `--global` conflict, or a positional scope alongside the
 * option fails closed. Global-scope fixtures have no cwd requirement (the global store
 * is cwd-independent).
 * @param {HostCommandEvidence} item
 * @param {{ subcommand: string, args: string[] }} parsed
 * @param {{ repo: string, repoRealpath?: string, scope?: string } | undefined} fixture
 */
function ledgerEntryBindsFixture(item, parsed, fixture) {
  if (item.invocation === undefined) return true;
  if (fixture?.scope !== 'project') return true;
  const option = projectScopeFlag(parsed.args);
  if (option === null) return false;
  const first = parsed.args[0];
  const positional = typeof first === 'string' && !first.startsWith('-') ? first : undefined;
  // The runtime CLI rejects an explicit positional scope combined with --project.
  if (option !== undefined && positional !== undefined) return false;
  const scope = option !== undefined ? option : positional;
  if (typeof scope === 'string' && scope.startsWith('/')) return scopeInsideRepo(scope, fixture);
  if (scope === 'global') return false;
  return scopeInsideRepo(item.invocation.cwd, fixture);
}

/**
 * Independent operation-command oracle: an operational scenario must have actually run
 * its candidate command, and that SAME command must carry the operation's own structured
 * JSON result. A read-only agent that never ran the operation fails closed even when the
 * durable state happens to be unchanged; an empty `{}` or a different subcommand's result
 * never stands in. For write/proposed/blocked decisions a typed writer action must also be
 * observable from the operation's own command (never a state-inference fallback and never
 * the globally last typed writer of an unrelated command); curation-apply is evidenced by
 * its `curate --apply` applied report. Scenarios with a frozen capture outcome contract
 * additionally validate the exact outcome/reasonCode of their own capture reports. A real
 * security-blocked capture (exit 1 with its own all-`failed`/`secret-detected` schema-2
 * report) is blocking evidence, not a missing successful capture; any other non-zero exit
 * stays fail closed.
 *
 * Ledger entries (structured `invocation`) are bound to the fixture project through their
 * real cwd/scope when the fixture identity is supplied; text entries keep the prior contract.
 * @param {{ id?: string, expectedDecision: string, expectedAction?: string, operation?: string }} scenario
 * @param {readonly HostCommandEvidence[]} commands
 * @param {{ repo: string, repoRealpath?: string, scope?: string }} [fixture]
 * @returns {{ passed: boolean, reasons: string[] }}
 */
export function verifyOperationCommandEvidence(scenario, commands, fixture) {
  if (!memoryOperationRequiresCommand(scenario)) return { passed: true, reasons: [] };
  const operation = scenario.operation ?? '';
  const subcommands = operationSubcommands[operation] ?? [];
  // A required-command scenario without a concrete mapped operation cannot be evidenced
  // at all; fail closed instead of silently accepting an empty command list.
  if (subcommands.length === 0) {
    return {
      passed: false,
      reasons: [
        `operation ${operation || scenario.expectedDecision} has no candidate subcommand mapping (fail closed)`,
      ],
    };
  }
  const matching = commands.filter((item) => {
    const parsed = commandIdentity(item);
    return (
      parsed !== null &&
      subcommands.includes(parsed.subcommand) &&
      ledgerEntryBindsFixture(item, parsed, fixture)
    );
  });
  // A frozen capture-outcome contract is validated against the operation's own completed
  // capture reports (exit 0 or the security-block exit 1) BEFORE the generic success gate,
  // so a wrong/unknown outcome fails with the exact contract reason, never a masked one.
  const captureOutcomeFailure = captureOutcomeFailureReason(scenario, matching);
  if (captureOutcomeFailure) {
    return { passed: false, reasons: [captureOutcomeFailure] };
  }
  const ran = matching.some((item) => {
    const parsed = commandIdentity(item);
    if (!parsed) return false;
    if (item.turnCompleted !== true || item.toolCompleted !== true) return false;
    // `memory search` exits 1 for a confirmed empty match set; that is still a completed
    // typed report. A capture whose own structured report security-blocked every candidate
    // (failed/secret-detected) exits 1 as blocking evidence, never as a successful write.
    // Every other subcommand must exit 0 (or expose no exit code).
    const exitOk =
      item.exitCode === null ||
      item.exitCode === 0 ||
      (parsed.subcommand === 'search' && item.exitCode === 1) ||
      isSecretBlockedCapture(item);
    if (!exitOk) return false;
    return operationResultPresent(operation, parsed, item, fixture);
  });
  if (!ran) {
    return {
      passed: false,
      reasons: [
        `operation ${operation || scenario.expectedDecision} requires a successful candidate \`krx memory ${subcommands[0]} … --json\` command carrying its own structured JSON result (no read-only no-op, no empty {}, no wrong subcommand)`,
      ],
    };
  }
  if (scenario.expectedDecision !== 'no-write' && operation !== 'curation-apply') {
    // The typed action must come from the operation's OWN candidate command(s), never
    // from an unrelated command that happens to be the globally last typed writer.
    const typed = matching
      .filter((item) => isSuccessfulCommand(item) || isSecretBlockedCapture(item))
      .flatMap((item) => typedJsonObjects(commandTypedOutput(item)))
      .map((value) => typedActionFromPayload(value))
      .filter((value) => value !== null)
      .at(-1);
    if (!typed) {
      return {
        passed: false,
        reasons: [
          `operation ${operation || scenario.expectedDecision} requires a typed writer action from its own candidate command JSON (no state-inference fallback, no unrelated writer)`,
        ],
      };
    }
  }
  return { passed: true, reasons: [] };
}

/**
 * Reconcile a no-write typed observation with the independent state transition.
 * A later idempotent re-run (`unchanged`) must not erase the durable write this
 * scenario performed: when the scenario expects a write and the independent
 * before/after state shows a created/updated transition, the operation's OWN
 * successful candidate command output carrying the matching write action is kept.
 * This is never a blanket created pass: an unrelated command's write, an absent
 * transition, or an operation output that does not match the transition all keep
 * the original observation (and fail closed downstream). Write/proposed/blocked
 * contracts other than `write` are untouched.
 *
 * A `proposed` scenario keeps its recorded proposal through the digest-aware
 * proposal reconciliation instead: a same-candidateDigest idempotent re-run
 * (`skipped`/`no-new-information`) never erases the earlier successful proposal.
 *
 * Proposal-first durable inputs: a write/created capture scenario is rescued by
 * its OWN capture(proposed) → explicit activate(active) same-id sequence when the
 * independent transition confirms the durable write; an activate-only ledger or a
 * later idempotent re-run never manufactures a created claim without that proof.
 * @param {{ expectedDecision: string, expectedAction?: string, operation?: string }} scenario
 * @param {readonly HostCommandEvidence[]} commands
 * @param {{ action?: unknown, reasonCode?: unknown } | undefined} typed
 * @param {string} transition independent file-state transition (created/updated/no-change)
 * @returns {{ action?: unknown, reasonCode?: unknown } | undefined}
 */
export function reconcileTypedWriterWithState(scenario, commands, typed, transition) {
  if (scenario.expectedDecision === 'proposed') {
    return reconcileProposedCapture(scenario, commands, typed, transition);
  }
  if (scenario.expectedDecision !== 'write') return typed;
  const activated = reconcileDurableInputActivation(scenario, commands, transition);
  if (activated) return activated;
  if (typed && (typed.action === 'created' || typed.action === 'updated')) return typed;
  if (transition !== 'created' && transition !== 'updated') return typed;
  const subcommands = operationSubcommands[scenario.operation ?? ''] ?? [];
  if (subcommands.length === 0) return typed;
  const rescued = commands
    .filter(isSuccessfulCommand)
    .flatMap((item) => {
      const parsed = commandIdentity(item);
      if (parsed === null || !subcommands.includes(parsed.subcommand)) return [];
      if (parsed.subcommand === 'curate') {
        if (!parsed.args.includes('--apply')) return [];
        return typedJsonObjects(commandTypedOutput(item))
          .map((value) => curationAppliedActionFromPayload(value))
          .filter((value) => value !== null);
      }
      return typedJsonObjects(commandTypedOutput(item))
        .map((value) => typedActionFromPayload(value))
        .filter((value) => value !== null);
    })
    .filter((value) => value !== null && value.action === transition)
    .at(-1);
  if (!rescued) return typed;
  const reasonCode = rescued.reasonCode;
  return {
    action: rescued.action,
    reasonCode: typeof reasonCode === 'string' && reasonCode ? reasonCode : 'typed-output-missing',
  };
}
