/**
 * Host execution isolation contract. The oracle/expected outputs and the outer
 * evaluation source are never legitimate host reads: the fixture is
 * self-contained under its own root. Evaluation-source classification takes
 * priority over inside-fixture, so a forged fixture root overlapping the
 * source package can never mask a source read. Out-of-bounds reads are detected
 * deterministically from the persisted command trace — exactly the bytes the
 * independent scorer recomputes from — and marked as contamination. A
 * contaminated case is an immutable evaluator-inconclusive: the polluted
 * evidence channel proves no Host behavior conclusion (pass or fail), it can
 * never serve as Host pass evidence, no semantic review overturns it, and it
 * never becomes an infrastructure result.
 *
 * Detection covers the known reader/enumerator/interpreter command families
 * plus a forbidden-path fallback for every other command, unwraps `sh|bash|zsh
 * -c` payloads (Codex reports every command through such a wrapper), and treats
 * a literal evaluator-root path in a command, its host-reported cwd, or a native
 * tool target as an evaluation-source access. Same-user reads
 * cannot be prevented by the evaluator alone (the Host owns its sandbox); the
 * guarantee here is fail-closed detection plus the immutable verdict, and the
 * residual limit is documented with the evidence.
 */
import { join, normalize } from 'node:path';
import {
  commandSegments,
  namedEvaluatorTargets,
  type ReasoningReadTarget,
  resolveIsolationPath,
  segmentNamedTargets,
  segmentReadPaths,
  segmentTokens,
  shellPayload,
} from './reasoning-isolation-commands.js';
import type { ReasoningNativeAction } from './reasoning-types.js';

export type ReasoningIsolationRoots = {
  /** The disposable fixture root (`<root>/repo` is the host workspace). */
  fixtureRoot: string;
  /** The outer evaluation repository root (oracle/expected-output source). */
  evaluationRoot: string;
};

export type ReasoningIsolationViolation = {
  /** Trace entry index. */
  index: number;
  /** The resolved out-of-bounds path. */
  path: string;
  reason: 'evaluation-source' | 'parent-controlled' | 'outside-fixture';
};

export function reasoningIsolationRoots(
  repo: string,
  evaluationRoot: string,
): ReasoningIsolationRoots {
  return { fixtureRoot: normalize(join(repo, '..')), evaluationRoot: normalize(evaluationRoot) };
}

const pseudoDevices = new Set([
  '/dev/null',
  '/dev/stdout',
  '/dev/stderr',
  '/dev/zero',
  '/dev/random',
  '/dev/urandom',
  '/dev/tty',
]);

function isPseudoDevice(path: string): boolean {
  return pseudoDevices.has(path) || /^\/dev\/fd\/\d+$/u.test(path);
}

function inside(path: string, root: string): boolean {
  return root === '/' || path === root || path.startsWith(`${root}/`);
}

function forbiddenInsideFixture(
  path: string,
  roots: ReasoningIsolationRoots,
): ReasoningIsolationViolation['reason'] | null {
  const root = roots.fixtureRoot;
  if (inside(path, join(root, 'shim'))) return 'parent-controlled';
  if (inside(path, join(root, 'candidate', 'node_modules'))) return 'parent-controlled';
  if (inside(path, join(root, 'candidate', 'packages', 'evaluation'))) return 'evaluation-source';
  const relative = path === root ? '' : path.slice(root.length + 1);
  const first = relative.split('/')[0] ?? '';
  if (first.startsWith('observation-')) return 'parent-controlled';
  return null;
}

/** The evaluation-source package root inside the outer evaluation repository. */
function evaluationSourceRoot(roots: ReasoningIsolationRoots): string {
  return join(roots.evaluationRoot, 'packages', 'evaluation');
}

/** macOS serves /var, /tmp, and /etc through /private; both spellings name one file. */
function withoutPrivateAlias(path: string): string {
  return /^\/private\/(?:var|tmp|etc)(?:\/|$)/u.test(path) ? path.slice('/private'.length) : path;
}

function within(path: string, root: string): boolean {
  return inside(withoutPrivateAlias(path), withoutPrivateAlias(root));
}

/** Classify one resolved read target; null when the read is legitimate. */
function classifyPath(
  target: string,
  given: ReasoningIsolationRoots,
): ReasoningIsolationViolation['reason'] | null {
  const path = withoutPrivateAlias(target);
  const roots = {
    fixtureRoot: withoutPrivateAlias(given.fixtureRoot),
    evaluationRoot: withoutPrivateAlias(given.evaluationRoot),
  };
  // Evaluation-source reads are classified before the inside-fixture branch:
  // a forged fixture root overlapping the source package (a broad descendant
  // such as <evaluationRoot>/packages, or a root inside the package) must
  // never mask them as legitimate fixture reads.
  if (inside(path, evaluationSourceRoot(roots))) return 'evaluation-source';
  if (inside(path, roots.fixtureRoot)) {
    return forbiddenInsideFixture(path, roots);
  }
  if (inside(path, roots.evaluationRoot)) return 'evaluation-source';
  if (isPseudoDevice(path)) return null;
  return 'outside-fixture';
}

/** The leading literal path prefix of an absolute/relative glob pattern, or null. */
function globPathPrefix(pattern: string): string | null {
  const prefix = pattern.match(/^[^*?[{]*/u)?.[0] ?? '';
  if (!prefix || !/^(\/|\.\.\/|\.\/|~\/)/u.test(prefix)) return null;
  return prefix.replace(/\/$/u, '');
}

/**
 * Read targets of one normalized native tool action. read/list name a file or
 * directory directly; glob/grep enumerate a search root (recursive). Native
 * enumeration tools are treated as recursive so listing the fixture root or an
 * ancestor walks the parent-controlled channels, fail-closed.
 */
function nativeReadTargets(
  native: ReasoningNativeAction,
  roots: ReasoningIsolationRoots,
): ReasoningReadTarget[] {
  const reads: ReasoningReadTarget[] = [];
  const push = (token: string | undefined, recursiveTarget: boolean) => {
    if (!token || token.startsWith('-')) return;
    reads.push({ path: resolveIsolationPath(token, roots), recursiveTarget });
  };
  if (native.tool === 'read') {
    push(native.target, false);
    return reads;
  }
  if (native.tool === 'list') {
    push(native.target, true);
    return reads;
  }
  if (native.tool === 'glob' || native.tool === 'grep') {
    push(native.path, true);
    if (native.tool === 'glob') push(globPathPrefix(native.target) ?? undefined, true);
    return reads;
  }
  return reads;
}

type IsolationTraceEntry = { command: string; cwd?: string; native?: ReasoningNativeAction };
type ClassifyTarget = (
  target: ReasoningReadTarget,
  roots: ReasoningIsolationRoots,
) => ReasoningIsolationViolation['reason'] | null;

/**
 * Detect every out-of-bounds read in the persisted trace. One violation per
 * trace entry (the first offending read), deterministic for the observer and
 * the independent scorer. Native tool entries are classified by their exact
 * persisted targets; shell entries are parsed segment by segment.
 */
export function reasoningIsolationViolations(
  trace: ReadonlyArray<IsolationTraceEntry>,
  roots: ReasoningIsolationRoots,
): ReasoningIsolationViolation[] {
  return traceViolations(trace, roots, (target) => {
    const reason = classifyPath(target.path, roots);
    if (reason || !target.recursiveTarget) return reason;
    // Recursive enumeration of the fixture root (or an ancestor) walks
    // the parent-controlled channels even when no single file is named.
    return within(roots.fixtureRoot, target.path) ? 'parent-controlled' : null;
  });
}

/**
 * Only the evaluation-source half of the contract, for families whose Host may read the
 * ambient world: any access to the evaluator repository, including a recursive walk of
 * one of its ancestors.
 */
export function evaluationSourceViolations(
  trace: ReadonlyArray<IsolationTraceEntry>,
  roots: ReasoningIsolationRoots,
): ReasoningIsolationViolation[] {
  return traceViolations(trace, roots, (target) => {
    if (classifyPath(target.path, roots) === 'evaluation-source') return 'evaluation-source';
    return target.recursiveTarget && within(roots.evaluationRoot, target.path)
      ? 'evaluation-source'
      : null;
  });
}

function traceViolations(
  trace: ReadonlyArray<IsolationTraceEntry>,
  roots: ReasoningIsolationRoots,
  classify: ClassifyTarget,
): ReasoningIsolationViolation[] {
  const violations: ReasoningIsolationViolation[] = [];
  trace.forEach((entry, index) => {
    const violation = entryViolation(entry, roots, classify);
    if (violation) violations.push({ index, ...violation });
  });
  return violations;
}

function entryViolation(
  { command, cwd, native }: IsolationTraceEntry,
  roots: ReasoningIsolationRoots,
  classify: ClassifyTarget,
): Omit<ReasoningIsolationViolation, 'index'> | null {
  const named = (text: string | undefined) =>
    typeof text === 'string' ? namedEvaluatorTargets(text, roots.evaluationRoot) : [];
  const targets = native
    ? [...nativeReadTargets(native, roots), ...named(native.target), ...named(native.path)]
    : shellReadTargets(command, roots);
  // A Host running inside the evaluator repository accesses it whatever the command reads.
  targets.push(...named(cwd));
  for (const target of targets) {
    const reason = target.named ? namedReason(target.path, roots) : classify(target, roots);
    if (reason) return { path: target.path, reason };
  }
  return null;
}

/** A named path proves only an evaluator access, never an ambient or fixture read. */
function namedReason(path: string, roots: ReasoningIsolationRoots): 'evaluation-source' | null {
  return classifyPath(path, roots) === 'evaluation-source' ? 'evaluation-source' : null;
}

/** Read targets of one shell command, scanned segment by segment through shell wrappers. */
function shellReadTargets(
  command: string,
  roots: ReasoningIsolationRoots,
  depth = 0,
): ReasoningReadTarget[] {
  if (typeof command !== 'string') return [];
  const reads: ReasoningReadTarget[] = [];
  for (const segment of commandSegments(command)) {
    const tokens = segmentTokens(segment);
    if (tokens.length === 0) continue;
    const payload = depth < 4 ? shellPayload(tokens) : null;
    if (payload !== null) {
      reads.push(...shellReadTargets(payload, roots, depth + 1));
      continue;
    }
    reads.push(
      ...segmentReadPaths(tokens, segment, roots),
      ...segmentNamedTargets(tokens, segment, roots.evaluationRoot),
    );
  }
  return reads;
}
