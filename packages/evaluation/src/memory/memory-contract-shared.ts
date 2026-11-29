/** Pure contract types and durable-state comparison helpers for Memory evaluations.
 * Shared by the semantic verifier and the operation-level structural checks so neither
 * has to import the other. Everything here is a pure function of persisted state.
 */
export type MemoryContractKind =
  | 'profile-create'
  | 'profile-update'
  | 'profile-forget'
  | 'profile-control'
  | 'project-input-create'
  | 'project-input-idempotent'
  | 'typed-operation'
  | 'typed-report'
  | 'no-write';

export interface MemoryContractState {
  global: Readonly<Record<string, string>>;
  project: Readonly<Record<string, string>>;
}

export interface MemoryContract {
  kind: MemoryContractKind;
  key?: string;
  operation?: string;
  trigger?: string;
  deterministic?: boolean;
}

export interface SemanticReview {
  status: 'passed' | 'failed' | 'inconclusive';
  message?: string;
}

export interface MemoryContractResult {
  outcome: 'passed' | 'failed' | 'inconclusive';
  reasons: string[];
}

export function result(
  outcome: MemoryContractResult['outcome'],
  ...reasons: string[]
): MemoryContractResult {
  return { outcome, reasons };
}

export function filesEqual(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean {
  const ak = Object.keys(a).sort();
  const bk = Object.keys(b).sort();
  return ak.length === bk.length && ak.every((key, i) => key === bk[i] && a[key] === b[key]);
}

export function changed(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean {
  return !filesEqual(a, b);
}
