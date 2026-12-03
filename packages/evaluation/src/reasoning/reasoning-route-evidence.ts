/**
 * Host-neutral reasoning route/bootstrap evidence contract, shared verbatim by
 * every Host observer and the independent scorer.
 *
 * A route observation comes from either:
 * - a strict bare `krx`/`kyrbis route --json` candidate invocation whose single
 *   whole JSON report carries `rawQuery === [prompt]` (the historical form), or
 * - the nested `route` object inside a verified bootstrap invocation: a real
 *   host runs bootstrap once and consumes the nested route, so the evaluator
 *   must not demand a hidden standalone route. The bootstrap must be a
 *   successful exact candidate bound to the fixture project whose sole
 *   positional query is exactly the scenario prompt; a nested `rawQuery`, when
 *   present, must agree too.
 *
 * `--project "$(pwd)"` / `--project $(pwd)` normalize only when the trace entry
 * carries independent host-reported cwd proof equal to the fixture repo; every
 * other expansion form and every missing/conflicting proof fails closed.
 */
import { basename, isAbsolute } from 'node:path';
import { exactCommandTokens, parseSingleJsonObject } from '../scenarios/support/command-tokens.mjs';
import type { ReasoningCommandTrace } from './reasoning-types.js';

const harnessExecutables = new Set(['krx', 'kyrbis']);

/** Sentinel token for the restricted `$(pwd)` project normalization. */
const reasoningPwdProjectSentinel = '\u0001PWD\u0001';

export type ParsedReasoningCandidate = {
  subcommand: 'route' | 'bootstrap';
  args: string[];
  tokens: string[];
  /** True when `--project` carried the exact `$(pwd)` form (needs cwd proof). */
  projectIsPwd: boolean;
};

/**
 * Strict single-command parse of a candidate Harness CLI reasoning invocation.
 * Only bare `krx`/`kyrbis` followed by `route` or `bootstrap` is accepted. The
 * sole permitted expansion is the whole-token `$(pwd)`/`"$(pwd)"` project
 * value, marked for later cwd-proof binding; shell conjunctions, pipes,
 * redirects, other expansions, comments, echo wrappers, multi-line scripts,
 * and ambient/absolute executable paths never resolve to the candidate.
 */
export function parseReasoningCandidateCommand(command: unknown): ParsedReasoningCandidate | null {
  if (typeof command !== 'string' || /[\r\n]/u.test(command)) return null;
  let projectIsPwd = false;
  let tokens = exactCommandTokens(command);
  if (!tokens) {
    const normalized = command.replace(
      /--project(\s+)("\$\(pwd\)"|\$\(pwd\))(?=\s|$)/u,
      `--project$1${reasoningPwdProjectSentinel}`,
    );
    if (normalized === command) return null;
    tokens = exactCommandTokens(normalized);
    if (!tokens) return null;
    projectIsPwd = true;
  }
  if (!tokens || tokens.length < 2) return null;
  if (tokens.some((token) => token?.startsWith('#'))) return null;
  if (!harnessExecutables.has(tokens[0] ?? '')) return null;
  const subcommand = tokens[1];
  if (subcommand !== 'route' && subcommand !== 'bootstrap') return null;
  const args = tokens.slice(2);
  if (projectIsPwd && !args.includes(reasoningPwdProjectSentinel)) return null;
  return { subcommand, args, tokens, projectIsPwd };
}

/** The adjacent `--project <value>` argument, or null. */
function reasoningProjectArgument(args: readonly string[]): string | null {
  const index = args.indexOf('--project');
  const value = index >= 0 ? args[index + 1] : undefined;
  return typeof value === 'string' ? value : null;
}

/**
 * The fixture-project binding of a bootstrap invocation. An absolute
 * `--project <repo>` must match exactly (or end in `/repo` when the scorer has
 * no derived repo). The `$(pwd)` form binds only with independent host-reported
 * cwd proof: the entry's `cwd` must equal the fixture repo (or be an absolute
 * path ending in `/repo` when the repo is unknown). Missing/conflicting proof
 * fails closed.
 */
function reasoningBootstrapProjectBound(
  parsed: ParsedReasoningCandidate,
  entry: ReasoningCommandTrace[number],
  repo: string | null,
): boolean {
  const project = reasoningProjectArgument(parsed.args);
  if (!project) return false;
  if (project === reasoningPwdProjectSentinel) {
    const cwd = entry.cwd;
    if (typeof cwd !== 'string' || !isAbsolute(cwd)) return false;
    return repo === null ? basename(cwd) === 'repo' : cwd === repo;
  }
  if (!isAbsolute(project)) return false;
  return repo === null ? basename(project) === 'repo' : project === repo;
}

/**
 * The sole positional query of a bootstrap invocation: flags consume their
 * value except the boolean `--json`. The nested-route contract requires exactly
 * one positional equal to the scenario prompt.
 */
function reasoningBootstrapPositionals(args: readonly string[]): string[] {
  const positionals: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === undefined) continue;
    if (token.startsWith('-')) {
      if (token !== '--json') index += 1;
      continue;
    }
    positionals.push(token);
  }
  return positionals;
}

/**
 * A verified bootstrap: successful exact candidate invocation, `--json`, and a
 * fixture-project binding (absolute path or cwd-proven `$(pwd)`).
 */
export function reasoningBootstrapIndex(trace: ReasoningCommandTrace, repo: string | null): number {
  return trace.findIndex((entry) => {
    const parsed = parseReasoningCandidateCommand(entry.command);
    return (
      parsed?.subcommand === 'bootstrap' &&
      parsed.args.includes('--json') &&
      entry.exitCode === 0 &&
      reasoningBootstrapProjectBound(parsed, entry, repo)
    );
  });
}

/** Extract one complete balanced JSON object starting at `output[start] === '{'`. */
function balancedObject(output: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < output.length; index += 1) {
    const character = output[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{') depth += 1;
    else if (character === '}') {
      depth -= 1;
      if (depth === 0) return output.slice(start, index + 1);
    }
  }
  return null;
}

/**
 * The nested route report inside a bootstrap output: the first complete
 * `"route": {...}` object carrying a `reasoningModes` array. Runs identically on
 * the raw output and on the persisted bounded bytes (the observer preserves the
 * nested object inside the byte budget), so a truncated object never counts.
 */
export function extractNestedRouteReport(output: unknown): Record<string, unknown> | null {
  if (typeof output !== 'string') return null;
  const pattern = /"route"\s*:\s*\{/gu;
  let match = pattern.exec(output);
  while (match !== null) {
    const object = balancedObject(output, match.index + match[0].length - 1);
    if (object) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(object);
      } catch {
        parsed = null;
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const report = parsed as Record<string, unknown>;
        if (Array.isArray(report.reasoningModes)) return report;
      }
    }
    match = pattern.exec(output);
  }
  return null;
}

/**
 * The exact nested-route substring to preserve inside the bounded trace bytes,
 * or null. The observer passes it to the shared byte budget so the scorer
 * extracts the identical object from the persisted output.
 */
export function nestedRoutePreserveNeedle(rawOutput: string): string | null {
  const pattern = /"route"\s*:\s*\{/gu;
  const match = pattern.exec(rawOutput);
  if (!match) return null;
  return balancedObject(rawOutput, match.index + match[0].length - 1);
}

export type ReasoningRouteEvidence = {
  routeIndex: number;
  routeReport: Record<string, unknown> | null;
  modes: Array<Record<string, unknown>>;
  routeRawQueryMatched: boolean;
  routeCommandSucceeded: boolean;
  routeSource: 'standalone' | 'bootstrap-nested' | 'none';
};

function modesFromReport(report: Record<string, unknown> | null): Array<Record<string, unknown>> {
  return Array.isArray(report?.reasoningModes)
    ? report.reasoningModes.filter((mode): mode is Record<string, unknown> =>
        Boolean(mode && typeof mode === 'object'),
      )
    : [];
}

/**
 * Recompute the route evidence purely from a persisted command trace and the
 * exact scenario prompt. A standalone route candidate always wins when present;
 * otherwise the first verified bootstrap's nested route counts, bound to the
 * exact prompt positional and the fixture project. `repo` is the known fixture
 * repo for the observer, or the scorer-derived repo (null when no section read
 * establishes the layout).
 */
export function observeReasoningRouteEvidence(
  trace: ReasoningCommandTrace,
  prompt: string,
  repo: string | null,
): ReasoningRouteEvidence {
  const parsed = trace.map(({ command }) => parseReasoningCandidateCommand(command));
  const standaloneIndex = trace.findIndex(
    (_entry, index) =>
      parsed[index]?.subcommand === 'route' && parsed[index]?.args.includes('--json') === true,
  );
  if (standaloneIndex >= 0) {
    const entry = trace[standaloneIndex];
    if (entry) {
      const report = parseSingleJsonObject(entry.output);
      const routeReport = report && Array.isArray(report.reasoningModes) ? report : null;
      const routeRawQueryMatched =
        Array.isArray(routeReport?.rawQuery) &&
        JSON.stringify(routeReport.rawQuery) === JSON.stringify([prompt]);
      return {
        routeIndex: standaloneIndex,
        routeReport,
        modes: modesFromReport(routeReport),
        routeRawQueryMatched,
        routeCommandSucceeded: entry.exitCode === 0,
        routeSource: 'standalone',
      };
    }
  }
  const bootstrapIndex = trace.findIndex((entry, index) => {
    const command = parsed[index];
    if (
      command?.subcommand !== 'bootstrap' ||
      !command.args.includes('--json') ||
      entry.exitCode !== 0 ||
      !reasoningBootstrapProjectBound(command, entry, repo)
    ) {
      return false;
    }
    const positionals = reasoningBootstrapPositionals(command.args);
    return positionals.length === 1 && positionals[0] === prompt;
  });
  if (bootstrapIndex >= 0) {
    const nested = extractNestedRouteReport(trace[bootstrapIndex]?.output);
    if (nested) {
      const routeRawQueryMatched =
        nested.rawQuery === undefined ||
        (Array.isArray(nested.rawQuery) &&
          JSON.stringify(nested.rawQuery) === JSON.stringify([prompt]));
      return {
        routeIndex: bootstrapIndex,
        routeReport: nested,
        modes: modesFromReport(nested),
        routeRawQueryMatched,
        routeCommandSucceeded: true,
        routeSource: 'bootstrap-nested',
      };
    }
  }
  return {
    routeIndex: -1,
    routeReport: null,
    modes: [],
    routeRawQueryMatched: false,
    routeCommandSucceeded: false,
    routeSource: 'none',
  };
}
