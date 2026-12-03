import { lstatSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { canonicalPath, isPathInside } from '@kyrbis/shared/filesystem/path';
import { resolveIntegerBudget } from '../../contract/integer-budget.js';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { canonicalSet, sha256Text } from '../storage/canonical-json.js';
import type { SourceAnchor } from './verification-record.js';

/**
 * External source observation (WP4 T04-01/T04-04). `observedDigest` for file
 * anchors is computed from safely bounded current content: regular non-symlink
 * files inside the workspace, per-file/total byte budgets and a deadline.
 * Missing, unreadable, out-of-bounds or budget-exhausted sources are reported
 * as issues — never as automatic errors, deletions or rewrites.
 */
export interface SourceAnchorBudget {
  maxAnchors: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxDurationMs: number;
}

const defaultSourceAnchorBudget: SourceAnchorBudget = {
  maxAnchors: 64,
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 16 * 1024 * 1024,
  maxDurationMs: 5_000,
};

export function resolveSourceAnchorBudget(
  options: Partial<SourceAnchorBudget> = {},
): SourceAnchorBudget {
  return {
    maxAnchors: resolveIntegerBudget(options.maxAnchors, defaultSourceAnchorBudget.maxAnchors, {
      subject: 'Source anchor count budget',
    }),
    maxFileBytes: resolveIntegerBudget(
      options.maxFileBytes,
      defaultSourceAnchorBudget.maxFileBytes,
      {
        subject: 'Source anchor file byte budget',
      },
    ),
    maxTotalBytes: resolveIntegerBudget(
      options.maxTotalBytes,
      defaultSourceAnchorBudget.maxTotalBytes,
      { subject: 'Source anchor total byte budget' },
    ),
    maxDurationMs: resolveIntegerBudget(
      options.maxDurationMs,
      defaultSourceAnchorBudget.maxDurationMs,
      { subject: 'Source anchor time budget' },
    ),
  };
}

const anchorIssueReasons = [
  'source-missing',
  'source-unreadable',
  'source-out-of-bounds',
  'source-not-regular',
  'source-no-workspace',
  'source-budget-exhausted',
] as const;
type AnchorIssueReason = (typeof anchorIssueReasons)[number];

export interface AnchorIssue {
  ref: string;
  reasonCode: AnchorIssueReason;
}

export interface SourceAnchorComputation {
  anchors: SourceAnchor[];
  issues: AnchorIssue[];
  bytesRead: number;
}

const schemePattern = /^[a-z][a-z0-9+.-]*:/iu;
const windowsAbsolutePattern = /^(?:[a-z]:[\\/]|\\\\)/iu;
const windowsDriveRelativePattern = /^[a-z]:(?:[^\\/]|$)/iu;

type SourceRefClassification =
  | { kind: 'file'; path: string }
  | { kind: 'reference' }
  | { kind: 'invalid-file' };

/**
 * Host-independent illegal file forms: POSIX absolute, Windows absolute/UNC,
 * drive-relative (`C:...`, bare `C:`) and current-drive-root (`\...`) paths.
 * The same predicate gates plain refs and explicit `file:` refs so a Windows
 * path can never masquerade as a workspace file on any host.
 */
function isIllegalFilePath(path: string): boolean {
  return (
    path.length === 0 ||
    path.startsWith('/') ||
    path.startsWith('\\') ||
    isAbsolute(path) ||
    windowsAbsolutePattern.test(path) ||
    windowsDriveRelativePattern.test(path)
  );
}

/**
 * File refs are plain workspace-relative paths or explicit `file:` refs.
 * Absolute POSIX/Windows paths and drive-relative paths are file-like but
 * illegal: they must surface as out-of-bounds issues, never as stable
 * reference anchors that could masquerade as verified sources.
 */
function classifySourceRef(ref: string): SourceRefClassification {
  if (ref.startsWith('file:')) {
    const path = ref.slice('file:'.length);
    return isIllegalFilePath(path) ? { kind: 'invalid-file' } : { kind: 'file', path };
  }
  if (/^<.*>$/u.test(ref)) return { kind: 'reference' };
  if (isIllegalFilePath(ref)) return { kind: 'invalid-file' };
  if (schemePattern.test(ref)) return { kind: 'reference' };
  return ref.length > 0 ? { kind: 'file', path: ref } : { kind: 'invalid-file' };
}

function observeFileAnchor(
  projectRoot: string,
  ref: string,
  filePath: string,
  budget: SourceAnchorBudget,
  state: { bytesRead: number; deadline: number },
): { anchor?: SourceAnchor; issue?: AnchorIssue } {
  if (isAbsolute(filePath) || filePath.split(/[\\/]/u).includes('..')) {
    return { issue: { ref, reasonCode: 'source-out-of-bounds' } };
  }
  const target = resolve(projectRoot, filePath);
  if (!isPathInside(projectRoot, target)) {
    return { issue: { ref, reasonCode: 'source-out-of-bounds' } };
  }
  const canonicalRoot = canonicalPath(projectRoot);
  const canonicalTarget = canonicalPath(target);
  if (!isPathInside(canonicalRoot, canonicalTarget)) {
    return { issue: { ref, reasonCode: 'source-out-of-bounds' } };
  }
  if (Date.now() > state.deadline) {
    return { issue: { ref, reasonCode: 'source-budget-exhausted' } };
  }
  let entry: ReturnType<typeof lstatSync>;
  try {
    entry = lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { issue: { ref, reasonCode: 'source-missing' } };
    }
    return { issue: { ref, reasonCode: 'source-unreadable' } };
  }
  if (entry.isSymbolicLink() || !entry.isFile()) {
    return { issue: { ref, reasonCode: 'source-not-regular' } };
  }
  if (entry.size > budget.maxFileBytes || entry.size > budget.maxTotalBytes - state.bytesRead) {
    return { issue: { ref, reasonCode: 'source-budget-exhausted' } };
  }
  let read: ReturnType<typeof readBoundedRegularFile>;
  try {
    read = readBoundedRegularFile(target, {
      maxBytes: budget.maxFileBytes,
      subject: `Source anchor ${ref}`,
    });
  } catch {
    return { issue: { ref, reasonCode: 'source-unreadable' } };
  }
  state.bytesRead += read.bytes;
  return { anchor: { kind: 'file', ref, observedDigest: sha256Text(read.content) } };
}

/**
 * Compute anchors for the exact current sourceRefs set. Non-file pointers get
 * a stable identity anchor; file refs are observed against current content.
 */
export function computeSourceAnchors(
  projectRoot: string | null,
  sourceRefs: readonly string[],
  options: Partial<SourceAnchorBudget> = {},
): SourceAnchorComputation {
  const budget = resolveSourceAnchorBudget(options);
  const refs = canonicalSet(sourceRefs);
  const anchors: SourceAnchor[] = [];
  const issues: AnchorIssue[] = [];
  const state = { bytesRead: 0, deadline: Date.now() + budget.maxDurationMs };
  if (refs.length > budget.maxAnchors) {
    return {
      anchors: [],
      issues: refs.map((ref) => ({ ref, reasonCode: 'source-budget-exhausted' as const })),
      bytesRead: 0,
    };
  }
  for (const ref of refs) {
    const classification = classifySourceRef(ref);
    if (classification.kind === 'invalid-file') {
      issues.push({ ref, reasonCode: 'source-out-of-bounds' });
      continue;
    }
    if (classification.kind === 'reference') {
      anchors.push({ kind: 'reference', ref, observedDigest: sha256Text(ref) });
      continue;
    }
    if (projectRoot === null) {
      issues.push({ ref, reasonCode: 'source-no-workspace' });
      continue;
    }
    const observed = observeFileAnchor(projectRoot, ref, classification.path, budget, state);
    if (observed.anchor) anchors.push(observed.anchor);
    if (observed.issue) issues.push(observed.issue);
  }
  return { anchors, issues, bytesRead: state.bytesRead };
}
