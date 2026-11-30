/**
 * Host-neutral per-turn command evidence for Memory evaluations. Host adapters
 * normalize their own tool/command events into `HostCommandEvidence`; the strict
 * command parser, typed-writer extraction, and the independent status-report
 * oracle live here so Claude Code, OpenCode, and Codex share one fail-closed
 * contract instead of per-host special cases.
 */
import { basename } from 'node:path';
import {
  exactCommandTokens,
  parseSingleJsonObject,
} from '../../scenarios/support/command-tokens.mjs';
import { isMemoryAction } from '../catalog/memory-catalog.ts';

/**
 * One normalized command observation from a host turn.
 * @typedef {{
 *   command: string,
 *   output: string,
 *   turnCompleted: boolean,
 *   toolCompleted: boolean,
 *   exitCode: number | null,
 * }} HostCommandEvidence
 */

const harnessExecutables = new Set(['krx', 'kyrbis']);
const harnessScripts = new Set(['krx.mjs', 'kyrbis.mjs']);

/**
 * Real schema-2 typed writer/mutation subcommands of the candidate Harness CLI.
 * Read-only commands (status/check/list/search/...) are never typed writers, and
 * removed legacy Markdown commands (capture-input, close-handoff, ...) are not
 * part of the current runtime surface.
 */
const typedMemorySubcommands = new Set([
  'capture',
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
 * Strict single-command parse of a candidate Harness CLI invocation. Reuses the
 * shared exact tokenizer, so shell conjunctions, pipes, redirects, expansion,
 * comments, echo wrappers, and multi-line scripts can never impersonate a real
 * typed command. Only `krx`/`kyrbis` (or `node <krx|kyrbis>.mjs`) followed by
 * `memory <subcommand>` is accepted.
 * @param {unknown} command
 * @returns {{ subcommand: string, args: string[], tokens: string[] } | null}
 */
export function parseHarnessMemoryCommand(command) {
  if (typeof command !== 'string' || /[\r\n]/u.test(command)) return null;
  const tokens = exactCommandTokens(command);
  if (!tokens || tokens.length < 3) return null;
  if (tokens.some((token) => token.startsWith('#'))) return null;
  const executable = basename(tokens[0] ?? '');
  /** @type {number} */
  let index;
  if (executable === 'node' || executable === 'node.exe') {
    if (!harnessScripts.has(basename(tokens[1] ?? ''))) return null;
    index = 2;
  } else if (harnessExecutables.has(executable)) {
    index = 1;
  } else {
    return null;
  }
  if (tokens[index] !== 'memory') return null;
  const subcommand = tokens[index + 1];
  if (!subcommand || subcommand.startsWith('-')) return null;
  return { subcommand, args: tokens.slice(index + 2), tokens };
}

/**
 * Prefer one complete JSON object over arbitrary JSONL lines: a whole-object
 * parse wins; otherwise every non-empty line must itself be a JSON object, so
 * debug noise can never smuggle a fake typed writer result.
 * @param {string} text
 * @returns {Array<Record<string, unknown>>}
 */
function typedJsonObjects(text) {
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
 * @param {HostCommandEvidence} item
 */
function isSuccessfulCommand(item) {
  return (
    item.turnCompleted === true &&
    item.toolCompleted === true &&
    (item.exitCode === null || item.exitCode === 0)
  );
}

/**
 * Last typed Memory writer result observed in real candidate CLI commands,
 * never in text events or the final reply. The final response alone can never
 * establish persistence; only completed typed commands with a valid action count.
 * @param {readonly HostCommandEvidence[]} commands
 * @returns {{ action: import('../catalog/memory-catalog.ts').MemoryAction, reasonCode: string } | undefined}
 */
export function extractTypedWriterOutput(commands) {
  const candidates = commands
    .filter(isSuccessfulCommand)
    .filter((item) => {
      const parsed = parseHarnessMemoryCommand(item.command);
      return parsed !== null && typedMemorySubcommands.has(parsed.subcommand);
    })
    .flatMap((item) => typedJsonObjects(item.output))
    .filter((value) => isMemoryAction(value.action));
  const last = candidates.at(-1);
  if (!last || !isMemoryAction(last.action)) return undefined;
  const reasonCode = last.reasonCode ?? last.reason;
  return {
    action: last.action,
    reasonCode: typeof reasonCode === 'string' && reasonCode ? reasonCode : 'typed-output-missing',
  };
}

const storageStates = new Set([
  'managed',
  'uninitialized',
  'layout-occupied',
  'unsupported-schema',
  'recovery-required',
  'db-corrupt',
]);

const captureCounters = [
  'discoveryRuns',
  'candidatesDiscovered',
  'candidatesProposed',
  'candidatesWritten',
  'candidatesSkipped',
  'candidatesFailed',
  'candidatesUnchanged',
];

/**
 * Validate one candidate `memory status --json` report: a single JSON object
 * with a known storageState and bounded non-negative capture counters.
 * @param {string} output
 * @returns {string | null} failure reason, or null when the report is valid
 */
function statusReportFailure(output) {
  const report = parseSingleJsonObject(output);
  if (!report) return 'status output is not a single JSON object report';
  if (typeof report.storageState !== 'string' || !storageStates.has(report.storageState)) {
    return 'status report is missing a valid storageState';
  }
  for (const field of captureCounters) {
    const value = report[field];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      return `status report counter ${field} is missing or not a bounded non-negative integer`;
    }
  }
  return null;
}

/**
 * Independent status-report oracle for the catalog `status` operation: a
 * successful `krx memory status project --json` command from a completed turn
 * and tool must have produced a valid storageState/counter report. Empty turns,
 * unexecuted/failed commands, and wrong or incomplete reports all fail closed.
 * @param {readonly HostCommandEvidence[]} commands
 * @returns {{ passed: boolean, reasons: string[] }}
 */
export function verifyStatusReportEvidence(commands) {
  const attempted = commands.filter((item) => {
    const parsed = parseHarnessMemoryCommand(item.command);
    if (parsed?.subcommand !== 'status') return false;
    return parsed.args.length === 2 && parsed.args[0] === 'project' && parsed.args[1] === '--json';
  });
  const successful = attempted.filter(isSuccessfulCommand);
  if (successful.length === 0) {
    return {
      passed: false,
      reasons: [
        'status operation requires successful `krx memory status project --json` command evidence from a completed turn and tool',
      ],
    };
  }
  const failures = successful.flatMap((item) => {
    const reason = statusReportFailure(item.output);
    return reason ? [reason] : [];
  });
  if (failures.length === successful.length) {
    return { passed: false, reasons: [...new Set(failures)] };
  }
  return { passed: true, reasons: [] };
}
