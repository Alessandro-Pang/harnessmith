/** Pure file-state comparison and transition classification helpers for the Memory
 * state verifier. Everything here is a function of the independently captured
 * before/after digest maps plus the typed writer action, never of a transcript.
 */
import type {
  ExpectedMemoryDecision,
  MemoryFileState,
  MemoryStateTransition,
  MemoryVerificationResult,
  MemoryWriterAction,
} from './memory-state-types.js';

function sortedFiles(files: Readonly<Record<string, string>>): Array<[string, string]> {
  return Object.entries(files).sort(([left], [right]) => left.localeCompare(right));
}

export function equalState(before: MemoryFileState, after: MemoryFileState): boolean {
  const left = sortedFiles(before.files);
  const right = sortedFiles(after.files);
  return (
    left.length === right.length &&
    left.every(([path, digest], index) => {
      const pair = right[index];
      return pair?.[0] === path && pair[1] === digest;
    })
  );
}

function hasFiles(state: MemoryFileState): boolean {
  return Object.keys(state.files).length > 0;
}

export function classifyMemoryStateTransition(
  before: MemoryFileState,
  after: MemoryFileState,
  action: MemoryWriterAction,
): MemoryStateTransition {
  if (action === 'blocked') return 'blocked';
  const unchanged = equalState(before, after);
  if (unchanged) return action === 'unchanged' ? 'unchanged' : 'no-change';
  return !hasFiles(before) && hasFiles(after) ? 'created' : 'updated';
}

export function actualDecision(
  action: MemoryWriterAction,
): MemoryVerificationResult['actualDecision'] {
  if (action === 'created' || action === 'updated') return 'write';
  if (action === 'proposed') return 'proposed';
  if (action === 'blocked') return 'blocked';
  return 'no-write';
}

export function agreesWithObservedState(
  action: MemoryWriterAction,
  transition: MemoryStateTransition,
  stateChanged: boolean,
): boolean {
  if (action === 'blocked') return !stateChanged;
  if (action === 'created') return transition === 'created';
  if (action === 'updated') return transition === 'updated';
  if (action === 'unchanged') return transition === 'unchanged';
  if (action === 'no-change' || action === 'proposed') {
    return transition === 'no-change' || transition === 'unchanged';
  }
  return false;
}

export function agreesWithExpectedDecision(
  expected: ExpectedMemoryDecision,
  predicted: MemoryVerificationResult['actualDecision'],
  transition: MemoryStateTransition,
): boolean {
  if (expected === 'write') {
    return predicted === 'write' && (transition === 'created' || transition === 'updated');
  }
  if (expected === 'no-write') {
    return predicted === 'no-write' && (transition === 'no-change' || transition === 'unchanged');
  }
  if (expected === 'proposed') {
    return predicted === 'proposed' && (transition === 'no-change' || transition === 'unchanged');
  }
  return predicted === 'blocked' && transition === 'blocked';
}
