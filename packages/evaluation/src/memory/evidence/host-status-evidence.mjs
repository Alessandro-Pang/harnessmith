/**
 * Independent status-report oracle for Memory evaluations: validates candidate
 * `memory status --json` reports and the project-scope command evidence required
 * by the catalog `status` operation. Fail-closed; never trusts text events.
 *
 * Schema 2: a report only counts when it is bound to the CURRENT fixture
 * repo/store. The expected identity is independent fixture metadata (persisted
 * by the producer in states.json, never derived from model output); the command
 * scope is normalized against the fixture repo and the report's own `root` must
 * equal the independently resolved central store root. Excluding `global` or
 * accepting any `managed` report is not enough: another project's managed store
 * is still a wrong-store report.
 */
import { parseSingleJsonObject } from '../../scenarios/support/command-tokens.mjs';
import { commandIdentity, commandTypedOutput, isSuccessfulCommand } from './host-command-parse.mjs';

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
 * Validate one candidate `memory status --json` report: a single schema-2 JSON
 * object with an absolute store root, a known storageState and bounded
 * non-negative capture counters. Store-identity binding is checked separately
 * against the expected fixture identity.
 * @param {string} output
 * @returns {string | null} failure reason, or null when the report is valid
 */
export function statusReportFailureReason(output) {
  const report = parseSingleJsonObject(output);
  if (!report) return 'status output is not a single JSON object report';
  if (report.version !== 2) return 'status report must be schema version 2';
  if (typeof report.root !== 'string' || !report.root.startsWith('/')) {
    return 'status report is missing an absolute store root';
  }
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
 * Lexical POSIX normalization for absolute scope/store paths: collapse `.`/`..`
 * segments and duplicate separators, drop the trailing separator. Pure so the
 * independent scorer can recompute it from saved evidence without filesystem
 * access; symlink resolution already happened in the producer's fixture identity.
 * @param {string} value
 */
export function normalizeAbsolutePath(value) {
  /** @type {string[]} */
  const parts = [];
  for (const segment of value.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return `/${parts.join('/')}`;
}

/**
 * Whether one normalized absolute scope addresses the fixture repo (the repo
 * itself or a checkout subdirectory, which the runtime resolves through the same
 * git root). Both the raw fixture path and its realpath form are accepted because
 * hosts may record either spelling of the same checkout. Shared with the
 * operation gate's ledger cwd binding.
 * @param {string} scope
 * @param {{ repo: string, repoRealpath?: string }} expected
 */
export function scopeInsideRepo(scope, expected) {
  const normalized = normalizeAbsolutePath(scope);
  for (const repo of [expected.repo, expected.repoRealpath]) {
    if (typeof repo !== 'string' || !repo.startsWith('/')) continue;
    const root = normalizeAbsolutePath(repo);
    if (normalized === root || normalized.startsWith(`${root}/`)) return true;
  }
  return false;
}

/**
 * Option-aware extraction of the unified `--project <path>` / `--project=<path>` scope
 * flag from candidate args. The flag may sit at any legal position — before or after
 * `--json` and the other subcommand flags — and both spellings the runtime CLI accepts
 * are recognized. Exactly one occurrence is allowed: a duplicate flag, a missing or
 * flag-shaped value, or an empty `=` value fails closed (null). `--global` is mutually
 * exclusive with `--project` and also fails closed. Returns `undefined` when no
 * `--project` flag is present so the caller keeps its positional/default-scope contract.
 * Shared by the status-report oracle and the operation gate's ledger fixture binding so
 * both recognize the identical scope grammar.
 * @param {readonly string[]} args
 * @returns {string | null | undefined} the single scope value, `undefined` when the flag
 *   is absent, or null when the scope grammar is malformed (fail closed)
 */
export function projectScopeFlag(args) {
  /** @type {string | undefined} */
  let value;
  let count = 0;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--project') {
      count += 1;
      const next = args[i + 1];
      if (typeof next !== 'string' || next.length === 0 || next.startsWith('-')) return null;
      value = next;
      i += 1; // consume the value so it is never re-scanned as a flag
    } else if (typeof arg === 'string' && arg.startsWith('--project=')) {
      count += 1;
      const attached = arg.slice('--project='.length);
      if (attached.length === 0) return null;
      value = attached;
    }
  }
  if (count === 0) return undefined;
  if (count > 1) return null;
  if (args.includes('--global')) return null;
  return value;
}

/**
 * Normalize the command scope of `krx memory status [scope] --json` against the
 * expected fixture repo. The CLI scope defaults to `.` (the fixture cwd), so a
 * bare `krx memory status --json` is a real project status command; `.`/`./`
 * address the fixture cwd as well (the report root still has to prove the store).
 * Absolute paths must resolve inside the fixture repo. `global`, the unsatisfiable
 * literal `project`, other relative paths and `~` expansion all fail closed.
 * @param {string} scope
 * @param {{ repo: string, repoRealpath?: string }} expected
 */
function scopeBindsFixtureRepo(scope, expected) {
  if (scope === '.' || scope === './') return true;
  if (!scope.startsWith('/')) return false;
  return scopeInsideRepo(scope, expected);
}

/**
 * Extract the single project scope of a status command: one positional token, or
 * the unified `--project <path>` / `--project=<path>` option (both spellings the
 * runtime CLI accepts). Exactly one `--json` is required; a missing option value,
 * a duplicated scope, `--global`, or any other flag fails closed (null). The option
 * extraction is shared with the operation gate's ledger binding (`projectScopeFlag`),
 * so both recognize the identical `--project` grammar at any legal position.
 * @param {string[]} args
 * @returns {string | null | undefined} the scope token (`undefined` = CLI default),
 *   or null when the argument shape is not a valid single-scope status command
 */
function statusScopeToken(args) {
  if (args.filter((arg) => arg === '--json').length !== 1) return null;
  const option = projectScopeFlag(args);
  if (option === null) return null;
  const rest = args.filter((arg) => arg !== '--json');
  if (option !== undefined) {
    // --project must be the ONLY scope: no positional token and no other flag.
    const spaceForm = rest.length === 2 && rest[0] === '--project';
    const equalsForm =
      rest.length === 1 && typeof rest[0] === 'string' && rest[0].startsWith('--project=');
    return spaceForm || equalsForm ? option : null;
  }
  if (rest.length === 0) return undefined;
  if (rest.length === 1) {
    const token = rest[0];
    if (typeof token !== 'string') return null;
    return token.startsWith('-') ? null : token;
  }
  return null;
}

/**
 * Independent status-report oracle for the catalog `status` operation: a successful
 * `krx memory status [project-scope] --json` command from a completed turn and tool must
 * have produced a valid schema-2 report describing the bound, initialized store of the
 * CURRENT fixture project (`storageState: managed`, `root` equal to the independently
 * resolved fixture store root). The CLI scope defaults to `.`, so the bare
 * `krx memory status --json` counts; the unified `--project <path>` option (space or
 * `=` spelling) binds exactly like an explicit positional scope. The scope is normalized
 * against the fixture repo, so another project's path (e.g. `/tmp/other-project`) or a
 * mismatched report root can never satisfy the oracle, and an `uninitialized` report
 * (or a `global` scope) cannot either. Ledger entries additionally bind a default/dot
 * scope through the real process cwd (a status run from outside the fixture checkout
 * never describes its store). Empty turns, unexecuted/failed commands, and wrong or
 * incomplete reports all fail closed.
 * @param {readonly import('./host-evidence.mjs').HostCommandEvidence[]} commands
 * @param {{ repo: string, repoRealpath?: string, storeRoot: string }} expected
 *   Independent fixture identity: the fixture repo (raw and realpath spellings) and
 *   the independently resolved central store root the report must describe.
 * @returns {{ passed: boolean, reasons: string[] }}
 */
export function verifyStatusReportEvidence(commands, expected) {
  if (
    !expected ||
    typeof expected.repo !== 'string' ||
    !expected.repo.startsWith('/') ||
    typeof expected.storeRoot !== 'string' ||
    !expected.storeRoot.startsWith('/')
  ) {
    return {
      passed: false,
      reasons: ['status operation requires the expected fixture repo/store identity'],
    };
  }
  const attempted = commands.filter((item) => {
    const parsed = commandIdentity(item);
    if (parsed?.subcommand !== 'status') return false;
    // Exactly one `--json` and one scope: a positional token or the unified
    // `--project <path>` option; any other flag shape fails closed.
    const scope = statusScopeToken(parsed.args);
    if (scope === null) return false;
    if (scope === undefined || scope === '.' || scope === './') {
      // Default/dot scope resolves from the process cwd; the ledger knows it exactly.
      if (item.invocation !== undefined) return scopeInsideRepo(item.invocation.cwd, expected);
      return true;
    }
    return scopeBindsFixtureRepo(scope, expected);
  });
  const successful = attempted.filter(isSuccessfulCommand);
  if (successful.length === 0) {
    return {
      passed: false,
      reasons: [
        'status operation requires successful `krx memory status [project-scope] --json` command evidence from a completed turn and tool, scoped to the fixture repo/store',
      ],
    };
  }
  const storeRoot = normalizeAbsolutePath(expected.storeRoot);
  const managed = successful.filter((item) => {
    const output = commandTypedOutput(item);
    if (statusReportFailureReason(output) !== null) return false;
    const report = parseSingleJsonObject(output);
    return (
      report?.storageState === 'managed' && normalizeAbsolutePath(String(report.root)) === storeRoot
    );
  });
  if (managed.length === 0) {
    const failures = successful.flatMap((item) => {
      const output = commandTypedOutput(item);
      const reason = statusReportFailureReason(output);
      if (reason) return [reason];
      const report = parseSingleJsonObject(output);
      if (report?.storageState !== 'managed') {
        return [
          'status report does not describe the managed project store (storageState must be managed)',
        ];
      }
      return ['status report root does not match the fixture project store (wrong-store report)'];
    });
    return { passed: false, reasons: [...new Set(failures)] };
  }
  return { passed: true, reasons: [] };
}
