/**
 * Operation-scoped typed-writer extraction for Memory evaluations (review F1).
 * The scenario observation must come from the operation's OWN candidate commands,
 * never the globally last typed writer: a legitimate close/supersede/curate after
 * the target capture can never overwrite it. Shared by the producer, the independent
 * scorer, and the operation-command oracle so every gate selects the SAME commands.
 */

import { isMemoryAction } from '../catalog/memory-catalog.ts';
import {
  commandIdentity,
  commandTypedOutput,
  curationAppliedActionFromPayload,
  isSecretBlockedCapture,
  isSuccessfulCommand,
  typedActionFromPayload,
  typedJsonObjects,
} from './host-command-parse.mjs';
import { commandBindsFixture } from './host-fixture-binding.mjs';

/**
 * Real schema-2 typed writer/mutation subcommands of the candidate Harness CLI.
 * Read-only commands (status/check/list/search/...) are never typed writers, and
 * removed legacy Markdown commands (capture-input, close-handoff, ...) are not
 * part of the current runtime surface.
 */
const typedMemorySubcommands = new Set([
  'capture',
  // Curation is a typed writer only through its `--apply` applied report; the
  // extraction below never counts a proposal-only report as a mutation.
  'curate',
  'shared-write',
  'reconcile-profile',
  'forget-profile',
  'profile-autopilot',
  'offer-handoff',
  'accept-handoff',
  'ack-handoff',
  'release-handoff',
  'capture-handoff',
  'supersede',
  'archive',
  'close',
  'promote',
  'verify',
  'reanchor',
  'corroborate',
  'storage-init',
  'recover',
]);

/**
 * Candidate subcommands that realize each catalog operation (schema-2 fixed path).
 * Shared by the operation-command oracle, the operation-scoped typed extraction,
 * and the idempotent-write reconciliation so every gate selects the SAME commands.
 * @type {Record<string, string[]>}
 */
export const operationSubcommands = {
  capture: ['capture'],
  'capture-input': ['capture'],
  'capture-finding': ['capture'],
  'capture-experience': ['capture'],
  'reconcile-profile': ['reconcile-profile'],
  'forget-profile': ['forget-profile'],
  'profile-autopilot': ['profile-autopilot'],
  handoff: ['capture-handoff'],
  'close-handoff': ['close'],
  'close-input': ['close'],
  supersede: ['supersede'],
  archive: ['archive'],
  'shared-write': ['shared-write'],
  'curation-apply': ['curate'],
  curate: ['curate'],
  maintain: ['maintain'],
  repair: ['repair-plan'],
  status: ['status'],
  search: ['search'],
  'profile-list': ['profile-list'],
};

/**
 * Last typed Memory writer result observed in real candidate CLI commands,
 * never in text events or the final reply. The final response alone can never
 * establish persistence; only completed typed commands with a valid action count.
 * A security-blocked capture (real exit 1 with its own all-secret-detected schema-2
 * report) counts as the typed `blocked` observation; every other non-zero exit stays
 * excluded.
 *
 * When a catalog `operation` is supplied (producer and independent scorer always do),
 * extraction is scoped to that operation's OWN candidate subcommands FIRST: a
 * legitimate close/supersede/curate after the target capture can never overwrite the
 * operation's observation, and an unrelated writer never leaks in. An operation
 * without a candidate mapping fails closed (undefined) — never a global fallback.
 * Without an operation the adapter-level normalization keeps the last typed writer.
 * @param {readonly import('./host-evidence.mjs').HostCommandEvidence[]} commands
 * @param {string} [operation]
 * @param {{ repo: string, repoRealpath?: string, scope?: string }} [fixture]
 *   Independent fixture identity. Attested invocations from another project are excluded
 *   before the ordering-authoritative last result is selected.
 * @returns {{ action: import('../catalog/memory-catalog.ts').MemoryAction, reasonCode: string } | undefined}
 */
export function extractTypedWriterOutput(commands, operation, fixture) {
  let subcommands = null;
  if (operation !== undefined) {
    subcommands = operationSubcommands[operation] ?? [];
    if (subcommands.length === 0) return undefined;
  }
  const candidates = commands
    .filter((item) => isSuccessfulCommand(item) || isSecretBlockedCapture(item))
    .flatMap((item) => {
      const parsed = commandIdentity(item);
      if (parsed === null || !typedMemorySubcommands.has(parsed.subcommand)) return [];
      if (!commandBindsFixture(item, parsed, fixture)) return [];
      if (subcommands !== null && !subcommands.includes(parsed.subcommand)) return [];
      // Curation counts only through its own `--apply` command; a proposal-only
      // report is read-only and an applied-shaped payload on any other subcommand
      // can never stand in for the validated applied report.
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
    .filter((value) => value !== null && isMemoryAction(value.action));
  const last = candidates.at(-1);
  if (!last || !isMemoryAction(last.action)) return undefined;
  const reasonCode = last.reasonCode;
  return {
    action: last.action,
    reasonCode: typeof reasonCode === 'string' && reasonCode ? reasonCode : 'typed-output-missing',
  };
}
