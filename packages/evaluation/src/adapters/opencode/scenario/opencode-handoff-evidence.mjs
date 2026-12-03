/**
 * OpenCode handoff invocation extraction from the normalized shared-shape
 * transcript. The exact token contract is the shared host-neutral one; only the
 * event source is adapter-side.
 */
import { basename } from 'node:path';
import {
  exactCommandTokens,
  parseSingleJsonObject,
} from '../../../scenarios/support/command-tokens.mjs';
import { sharedJsonEvents } from './opencode-events.mjs';

/** @param {unknown} stdout */
export function extractHandoffInvocations(stdout) {
  return sharedJsonEvents(stdout).flatMap((event) => {
    const item = event.item;
    if (event.type !== 'item.completed' || item?.type !== 'command_execution') return [];
    const command = String(item.command ?? '');
    const tokens = exactCommandTokens(command);
    if (!tokens) return [];
    if (
      tokens.length !== 8 ||
      basename(tokens[0]) !== 'node' ||
      !/(?:^|\/)krx\.mjs$/i.test(tokens[1]) ||
      tokens[2] !== 'memory' ||
      tokens[3] !== 'capture-handoff' ||
      tokens[5] !== '--payload-file' ||
      tokens[7] !== '--json' ||
      tokens.filter((token) => token === '--payload-file').length !== 1 ||
      tokens.filter((token) => token === '--json').length !== 1 ||
      tokens[6].startsWith('-')
    ) {
      return [];
    }
    const payloadPath = tokens[6];
    if (!payloadPath || payloadPath.startsWith('$')) return [];
    const output = String(item.aggregated_output ?? '');
    const parsed = parseSingleJsonObject(output);
    return [
      {
        command,
        payloadPath,
        exitCode: typeof item.exit_code === 'number' ? item.exit_code : null,
        completed: item.status === 'completed' && item.exit_code === 0,
        action: typeof parsed?.action === 'string' ? parsed.action : null,
        parsedOutput: parsed,
        output,
      },
    ];
  });
}
