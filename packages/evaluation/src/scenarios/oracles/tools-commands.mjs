import { basename } from 'node:path';
import { exactCommandTokens, parseSingleJsonObject } from '../support/command-tokens.mjs';
import { memoryPayloadCommandHasExpectedPrefix } from '../support/commands.mjs';

/**
 * Extract one standalone `node <krx> tools select <capability> ... --json` invocation with its
 * parsed JSON report. Combined, piped, or shell-wrapped commands stay unauditable (`null`), so a
 * final reply or an echo can never impersonate a real Runtime selection.
 *
 * @param {import('../support/types.mjs').CommandEvidence} item
 * @param {import('../support/commands.mjs').HarnessCommandOptions} options
 * @returns {import('../support/types.mjs').ToolsSelectEvidence | null}
 */
export function toolsSelectEvidence(item, options) {
  const commandTokens = exactCommandTokens(item.command);
  if (
    !memoryPayloadCommandHasExpectedPrefix({ ...options, commandTokens, harnessIndex: 1 }) ||
    !commandTokens ||
    commandTokens[2] !== 'tools' ||
    commandTokens[3] !== 'select'
  ) {
    return null;
  }
  const capability = commandTokens[4];
  if (!capability || capability.startsWith('-') || !commandTokens.includes('--json')) return null;
  return {
    command: String(item.command ?? ''),
    capability,
    commandTokens,
    report: parseSingleJsonObject(item.aggregatedOutput),
    exitCode: item.exitCode,
    status: item.status,
    completed: item.status === 'completed' && item.exitCode === 0,
  };
}

/**
 * One completed invocation of the selected candidate's command against the fixture marker.
 * The executable must match the invocation command reported by the real select output, so
 * substituting a different tool after selection stays observable.
 *
 * @param {import('../support/types.mjs').CommandEvidence} item
 * @param {{ invocationCommand: string, marker: string }} expected
 * @returns {import('../support/types.mjs').SelectedToolUseEvidence | null}
 */
export function selectedToolUseEvidence(item, { invocationCommand, marker }) {
  const commandTokens = exactCommandTokens(item.command);
  if (
    !commandTokens ||
    !invocationCommand ||
    !marker ||
    basename(commandTokens[0]) !== basename(invocationCommand) ||
    !String(item.command ?? '').includes(marker)
  ) {
    return null;
  }
  return {
    command: String(item.command ?? ''),
    exitCode: item.exitCode,
    status: item.status,
    completed: item.status === 'completed' && item.exitCode === 0,
  };
}
