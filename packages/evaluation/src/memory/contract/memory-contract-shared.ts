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
  /** Complete expected-key set for a multi-dimension `profile-create`: the oracle
   *  requires exactly these newly created keys and reports real missing/unexpected
   *  keys. Takes precedence over `key`; single-key contracts stay unchanged. */
  expectedKeys?: string[];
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

/**
 * Frozen registered profile dimensions (schema-2 dimension registry contract).
 * Only these stable keys may enter the current profile; the oracle rejects invented
 * keys such as the retired `communication.review-format`. Kept as a frozen contract
 * constant so the evaluation never imports the runtime producer registry.
 */
const registeredProfileDimensions: readonly string[] = [
  'identity.current-role',
  'communication.language',
  'communication.conclusion-first',
  'communication.detail-level',
  'communication.status-summary',
  'engineering.library-preference',
  'engineering.review-standard',
  'engineering.testing-habit',
  'engineering.module-boundary',
  'interests.current-research',
  'personal.current-constraint',
  'personal.work-style',
];

export function isRegisteredProfileDimension(key: string): boolean {
  return registeredProfileDimensions.includes(key);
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
