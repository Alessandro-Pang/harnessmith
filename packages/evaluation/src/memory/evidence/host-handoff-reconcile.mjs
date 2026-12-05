/**
 * Handoff creation reconciliation for Memory evaluations: after a real
 * `capture-handoff` created the record, a legitimate same-id update (the runtime
 * returns `updated` with a revision bump for a repeated session snapshot) still
 * satisfies the catalog `created` expectation. Shared by the producer execution,
 * the adapter bindings, and the independent scorer so all sides normalize identically.
 */
import { isMemoryAction } from '../catalog/memory-catalog.ts';
import {
  commandIdentity,
  commandTypedOutput,
  isSuccessfulCommand,
  typedJsonObjects,
} from './host-command-parse.mjs';
import { commandBindsFixture } from './host-fixture-binding.mjs';

/**
 * The operation's OWN completed capture-handoff outputs must prove a created→updated
 * sequence for ONE identical non-empty memoryId; only then is the scenario observation
 * normalized to created (keeping the real last reasonCode). An updated-only ledger, a
 * different id, an unrelated writer, or any other operation/expectation keeps the
 * original observation — a created claim is never manufactured without creation proof.
 * @param {{ expectedDecision: string, expectedAction?: string, operation?: string }} scenario
 * @param {readonly import('./host-evidence.mjs').HostCommandEvidence[]} commands
 * @param {{ action?: unknown, reasonCode?: unknown } | undefined} typed
 * @param {{ repo: string, repoRealpath?: string, scope?: string }} [fixture]
 * @returns {{ action?: unknown, reasonCode?: unknown } | undefined}
 */
export function reconcileHandoffCreatedUpdate(scenario, commands, typed, fixture) {
  if (scenario.operation !== 'handoff' || scenario.expectedAction !== 'created') return typed;
  if (typed?.action !== 'updated') return typed;
  const own = commands.filter(isSuccessfulCommand).flatMap((item) => {
    const parsed = commandIdentity(item);
    if (parsed === null || parsed.subcommand !== 'capture-handoff') return [];
    if (!commandBindsFixture(item, parsed, fixture)) return [];
    return typedJsonObjects(commandTypedOutput(item))
      .filter(
        (value) =>
          isMemoryAction(value.action) &&
          typeof value.memoryId === 'string' &&
          value.memoryId.length > 0,
      )
      .map((value) => ({
        action: value.action,
        memoryId: String(value.memoryId),
        reasonCode: value.reasonCode,
      }));
  });
  if (own.length < 2) return typed;
  const first = own[0];
  const last = own[own.length - 1];
  if (!first || !last) return typed;
  if (first.action !== 'created' || last.action !== 'updated') return typed;
  if (own.some((output) => output.memoryId !== first.memoryId)) return typed;
  const reasonCode = last.reasonCode;
  return {
    action: 'created',
    reasonCode: typeof reasonCode === 'string' && reasonCode ? reasonCode : 'typed-output-missing',
  };
}
