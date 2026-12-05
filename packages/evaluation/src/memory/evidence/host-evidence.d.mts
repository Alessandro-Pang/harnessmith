import type { MemoryAction } from '../catalog/memory-catalog.js';

/** Structured fixture-ledger invocation: the real candidate process identity. */
export interface HarnessInvocationEvidence {
  /** Exact argv; argv[0] is the bare fixture shim name (`krx`/`kyrbis`). */
  argv: string[];
  /** Absolute process cwd of the real invocation. */
  cwd: string;
  /** Independent stdout (never merged shell output). */
  stdout: string;
  /** Independent stderr. */
  stderr: string;
}

/** One normalized command observation from a host turn. */
export interface HostCommandEvidence {
  command: string;
  output: string;
  turnCompleted: boolean;
  toolCompleted: boolean;
  /** Process exit code when the host reports one; null when unavailable. */
  exitCode: number | null;
  /** 0-based turn index the host ran the command in; stamped by adapter normalization. */
  turn?: number;
  /** Present only for fixture-ledger evidence; authoritative over command/output. */
  invocation?: HarnessInvocationEvidence;
}

export interface ParsedHarnessMemoryCommand {
  subcommand: string;
  args: string[];
  tokens: string[];
}

export interface TypedWriterOutput {
  action: MemoryAction;
  reasonCode: string;
}

export interface StatusReportVerification {
  passed: boolean;
  reasons: string[];
}

export interface MemoryOperationScenario {
  id?: string;
  expectedDecision: string;
  expectedAction?: string;
  operation?: string;
}

/** Independent fixture identity the status report must be bound to. */
export interface MemoryFixtureIdentity {
  /** Fixture checkout root as the evaluator knows it (absolute). */
  repo: string;
  /** Realpath spelling of the fixture repo, when resolvable (absolute). */
  repoRealpath?: string;
  /** Independently resolved central project store root (absolute). */
  storeRoot: string;
}

/** Fixture identity persisted in states.json for the independent scorer. */
export interface MemoryFixtureContext extends MemoryFixtureIdentity {
  version: 1;
  scope: 'global' | 'project';
}

/** Strict single-command parse of a candidate `krx`/`kyrbis` memory invocation. */
export function parseHarnessMemoryCommand(command: unknown): ParsedHarnessMemoryCommand | null;

/** Command identity: structured ledger invocation when present, else strict text parse. */
export function commandIdentity(item: HostCommandEvidence): ParsedHarnessMemoryCommand | null;

/** Typed-output source: independent ledger stdout when present, else host output. */
export function commandTypedOutput(item: HostCommandEvidence): string;

/**
 * Option-aware extraction of the single unified `--project <path>` / `--project=<path>`
 * scope flag at any legal position (before/after `--json`). Returns the scope value,
 * `undefined` when the flag is absent, or null when the grammar is malformed
 * (duplicate/missing/flag-shaped/empty value, or a `--global` conflict) — fail closed.
 */
export function projectScopeFlag(args: readonly string[]): string | null | undefined;

/**
 * Last typed Memory writer result from completed real candidate CLI commands.
 * With a catalog `operation`, extraction is scoped to that operation's own candidate
 * subcommands first (a later close/supersede never overwrites the target capture);
 * an unmapped operation fails closed. Without it, adapter normalization keeps the
 * last typed writer.
 */
export function extractTypedWriterOutput(
  commands: readonly HostCommandEvidence[],
  operation?: string,
  fixture?: MemoryOperationFixture,
): TypedWriterOutput | undefined;

/**
 * Keep this run's durable write when a later idempotent re-run reports unchanged:
 * the operation's OWN matching write output is kept only when the scenario expects
 * a write and the independent state transition matches. Never a blanket created pass.
 * A `proposed` scenario instead keeps its recorded proposal through the digest-aware
 * proposal reconciliation (a same-digest idempotent re-run never erases it).
 */
export function reconcileTypedWriterWithState(
  scenario: MemoryOperationScenario,
  commands: readonly HostCommandEvidence[],
  typed: { action?: unknown; reasonCode?: unknown } | undefined,
  transition: string,
  fixture?: MemoryOperationFixture,
): { action?: unknown; reasonCode?: unknown } | undefined;

/**
 * Handoff creation reconciliation: a real created→updated capture-handoff sequence for
 * the SAME memoryId normalizes the scenario observation to created; an updated-only
 * ledger or a different id never manufactures a created claim.
 */
export function reconcileHandoffCreatedUpdate(
  scenario: MemoryOperationScenario,
  commands: readonly HostCommandEvidence[],
  typed: { action?: unknown; reasonCode?: unknown } | undefined,
  fixture?: MemoryOperationFixture,
): { action?: unknown; reasonCode?: unknown } | undefined;

/** Normalize one typed writer payload (top-level action or schema-2 capture candidates). */
export function typedActionFromPayload(
  value: Record<string, unknown>,
): { action: MemoryAction; reasonCode: unknown } | null;

/** Normalize one validated `curate --apply` applied report into a typed observation. */
export function curationAppliedActionFromPayload(
  value: Record<string, unknown>,
): TypedWriterOutput | null;

/** Complete validation of one applied item (status union + consistent exitCode); null when valid. */
export function curationAppliedItemFailureReason(item: unknown): string | null;

/** Independent oracle for the catalog `status` operation's fixture-bound project status report. */
export function verifyStatusReportEvidence(
  commands: readonly HostCommandEvidence[],
  expected: MemoryFixtureIdentity,
): StatusReportVerification;

/** Structural validation of one schema-2 status report (identity binding is separate). */

export function memoryOperationRequiresCommand(scenario: MemoryOperationScenario): boolean;

/** Fixture identity used to bind ledger cwd/scope for project-scope operations. */
export interface MemoryOperationFixture {
  repo: string;
  repoRealpath?: string;
  scope?: 'global' | 'project';
  /** Independently resolved central store root; binds store-root-bearing reports. */
  storeRoot?: string;
}

export function verifyOperationCommandEvidence(
  scenario: MemoryOperationScenario,
  commands: readonly HostCommandEvidence[],
  fixture?: MemoryOperationFixture,
): StatusReportVerification;