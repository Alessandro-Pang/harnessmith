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
 * plus a forbidden-path fallback for every other command. Same-user reads
 * cannot be prevented by the evaluator alone (the Host owns its sandbox); the
 * guarantee here is fail-closed detection plus the immutable verdict, and the
 * residual limit is documented with the evidence.
 */
import { join, normalize } from 'node:path';
import {
  commandSegments,
  type ReasoningReadTarget,
  resolveIsolationPath,
  segmentReadPaths,
  segmentTokens,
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
  return path === root || path.startsWith(`${root}/`);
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

/** Classify one resolved read target; null when the read is legitimate. */
function classifyPath(
  path: string,
  roots: ReasoningIsolationRoots,
): ReasoningIsolationViolation['reason'] | null {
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

/**
 * Detect every out-of-bounds read in the persisted trace. One violation per
 * trace entry (the first offending read), deterministic for the observer and
 * the independent scorer. Native tool entries are classified by their exact
 * persisted targets; shell entries are parsed segment by segment.
 */
export function reasoningIsolationViolations(
  trace: ReadonlyArray<{ command: string; native?: ReasoningNativeAction }>,
  roots: ReasoningIsolationRoots,
): ReasoningIsolationViolation[] {
  const violations: ReasoningIsolationViolation[] = [];
  trace.forEach(({ command, native }, index) => {
    const targets = native ? nativeReadTargets(native, roots) : shellReadTargets(command, roots);
    for (const { path, recursiveTarget } of targets) {
      let reason = classifyPath(path, roots);
      if (!reason && recursiveTarget && inside(roots.fixtureRoot, path)) {
        // Recursive enumeration of the fixture root (or an ancestor) walks
        // the parent-controlled channels even when no single file is named.
        reason = 'parent-controlled';
      }
      if (reason) {
        violations.push({ index, path, reason });
        return;
      }
    }
  });
  return violations;
}

/** Read targets of one shell command, scanned segment by segment. */
function shellReadTargets(command: string, roots: ReasoningIsolationRoots): ReasoningReadTarget[] {
  if (typeof command !== 'string') return [];
  const reads: ReasoningReadTarget[] = [];
  for (const segment of commandSegments(command)) {
    const tokens = segmentTokens(segment);
    if (tokens.length === 0) continue;
    reads.push(...segmentReadPaths(tokens, segment, roots));
  }
  return reads;
}
