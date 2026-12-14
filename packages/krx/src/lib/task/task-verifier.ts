import type { TaskVerifier } from '../../types.js';

/**
 * Pre-bound verifier contract (design §3.2 / WP5). A verifier is fixed at
 * `task init`/`task accept` planning time; `task verify` only re-executes the
 * identical command/args/scopes (or file). Pre-binding proves the command was
 * not swapped at verification time — it never proves the command semantically
 * satisfies the free-text criterion, and the CLI cannot tell an agent-invented
 * command from an owner-bound one: a ledger is not an ownership boundary. What
 * the CLI does enforce is that a verifier which never executes anything
 * (`file`/`diff`) must be bound as an explicit, acknowledged act.
 */

const verifierKinds = new Set(['command', 'test', 'file', 'diff']);

function assertStringArray(value: unknown, field: string, allowEmpty: boolean): string[] {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) {
    throw new Error(
      `Verifier ${field} must be ${allowEmpty ? 'an array' : 'a non-empty array'} of strings`,
    );
  }
  if (value.some((item) => typeof item !== 'string' || (!allowEmpty && !item.trim()))) {
    throw new Error(`Verifier ${field} entries must be non-empty strings`);
  }
  return value as string[];
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Verifier ${field} must be a non-empty string`);
  }
  return value.trim();
}

/** Parse and normalize a verifier JSON value into its exact canonical shape. */
export function parseVerifier(value: unknown): TaskVerifier {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Verifier must be a JSON object with a supported kind');
  }
  const input = value as Record<string, unknown>;
  const kind = input.kind;
  if (typeof kind !== 'string' || !verifierKinds.has(kind)) {
    throw new Error(`Unsupported verifier kind: ${String(kind)}`);
  }
  if (kind === 'command' || kind === 'test') {
    const allowed = new Set(['kind', 'command', 'args', 'scopes']);
    const extra = Object.keys(input).filter((key) => !allowed.has(key));
    if (extra.length > 0) throw new Error(`Unsupported verifier fields: ${extra.join(', ')}`);
    return {
      kind,
      command: assertNonEmptyString(input.command, 'command'),
      args: assertStringArray(input.args ?? [], 'args', true),
      scopes: assertStringArray(input.scopes, 'scopes', false),
    };
  }
  if (kind === 'file') {
    const allowed = new Set(['kind', 'file']);
    const extra = Object.keys(input).filter((key) => !allowed.has(key));
    if (extra.length > 0) throw new Error(`Unsupported verifier fields: ${extra.join(', ')}`);
    return { kind, file: assertNonEmptyString(input.file, 'file') };
  }
  const allowed = new Set(['kind', 'scopes']);
  const extra = Object.keys(input).filter((key) => !allowed.has(key));
  if (extra.length > 0) throw new Error(`Unsupported verifier fields: ${extra.join(', ')}`);
  return { kind: 'diff', scopes: assertStringArray(input.scopes, 'scopes', false) };
}

/** Stable identity serialization: fixed key order per kind, exact array order. */
function verifierIdentity(verifier: TaskVerifier): string {
  if (verifier.kind === 'command' || verifier.kind === 'test') {
    return JSON.stringify({
      kind: verifier.kind,
      command: verifier.command,
      args: verifier.args,
      scopes: verifier.scopes,
    });
  }
  if (verifier.kind === 'file') {
    return JSON.stringify({ kind: verifier.kind, file: verifier.file });
  }
  return JSON.stringify({ kind: verifier.kind, scopes: verifier.scopes });
}

/**
 * A `file`/`diff` verifier never runs a check: it only proves that an artifact
 * or the workspace is unchanged. Binding one must therefore be an explicit act,
 * so a caller has to acknowledge it instead of silently creating a criterion
 * that can pass without executing anything.
 */
export function assertVerifierBindingAcknowledged(
  verifier: TaskVerifier,
  acknowledged: boolean,
): void {
  if ((verifier.kind === 'file' || verifier.kind === 'diff') && !acknowledged) {
    throw new Error(
      `Binding a ${verifier.kind} verifier requires explicit acknowledgment (--yes): it never executes a check`,
    );
  }
}

export function verifiersEqual(
  left: TaskVerifier | undefined,
  right: TaskVerifier | undefined,
): boolean {
  if (!left || !right) return false;
  return verifierIdentity(left) === verifierIdentity(right);
}

export interface VerifyRequestFields {
  type?: 'command' | 'test' | 'file' | 'diff' | undefined;
  command?: string | undefined;
  args?: string[] | undefined;
  scope?: string[] | undefined;
  file?: string | undefined;
}

/**
 * Reject any caller-supplied verification field that drifts from the pre-bound
 * verifier. Omitted fields fall back to the pre-bound values; execution always
 * uses the pre-bound verifier, never a caller-invented command.
 */
export function assertVerifyRequestMatchesVerifier(
  verifier: TaskVerifier,
  request: VerifyRequestFields,
): void {
  const drift: string[] = [];
  const commandVerifier = verifier.kind === 'command' || verifier.kind === 'test';
  if (request.type !== undefined && request.type !== verifier.kind) drift.push('type');
  if (request.command !== undefined) {
    if (!commandVerifier || request.command.trim() !== verifier.command) drift.push('command');
  }
  if (request.args !== undefined && request.args.length > 0) {
    if (!commandVerifier || JSON.stringify(request.args) !== JSON.stringify(verifier.args)) {
      drift.push('args');
    }
  }
  if (request.scope !== undefined && request.scope.length > 0) {
    const scopes = verifier.kind === 'file' ? undefined : verifier.scopes;
    if (!scopes || JSON.stringify(request.scope) !== JSON.stringify(scopes)) drift.push('scopes');
  }
  if (request.file !== undefined) {
    if (verifier.kind !== 'file' || request.file !== verifier.file) drift.push('file');
  }
  if (drift.length > 0) {
    throw new Error(
      `Task verification drift: ${drift.join(', ')} differ from the pre-bound verifier; verify only executes the pre-bound command, args and scopes`,
    );
  }
}

/** Build the mechanical execution input from the pre-bound verifier. */
export function verifierExecutionInput(
  verifier: TaskVerifier,
  timeoutMs?: number,
): {
  type: 'command' | 'test' | 'file' | 'diff';
  command?: string;
  args?: string[];
  scope?: string[];
  file?: string;
  timeoutMs?: number;
} {
  const timeout = timeoutMs === undefined ? {} : { timeoutMs };
  if (verifier.kind === 'command' || verifier.kind === 'test') {
    return {
      type: verifier.kind,
      command: verifier.command,
      args: verifier.args,
      scope: verifier.scopes,
      ...timeout,
    };
  }
  if (verifier.kind === 'file') {
    return { type: 'file', file: verifier.file, ...timeout };
  }
  return { type: 'diff', scope: verifier.scopes, ...timeout };
}
