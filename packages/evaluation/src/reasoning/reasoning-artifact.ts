import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { reasoningArtifactSchemaViolations } from './reasoning-schema.js';
import type { ReasoningScenario } from './reasoning-types.js';

const maximumReasoningResultBytes = 64 * 1024;

type JsonObject = Record<string, unknown>;

/** One host artifact contract violation, bound to the offending field. */
type ReasoningArtifactViolation = { field: string; message: string };

/**
 * Reading the host result artifact separates two failure classes:
 * - `io-failure`: the evaluator could not safely read a bounded regular file
 *   (unreadable, non-regular, symlink, or over the byte bound). This is an
 *   evaluator I/O contract failure and stays `evaluator-failed`.
 * - `artifact`: the bytes were read successfully. `violations` lists every host
 *   content contract breach (malformed JSON, non-object, wrong-type fields).
 *   These are host behavior failures: the observer keeps the collected evidence
 *   and lets the fixture oracle / required-artifact gate fail the case, never
 *   masking them as an evaluator failure. An absent file reads as `{}` with no
 *   violations (the host simply produced nothing).
 */
export type ReasoningArtifactRead =
  | { kind: 'artifact'; artifact: JsonObject; violations: ReasoningArtifactViolation[] }
  | { kind: 'io-failure'; error: string };

function isJsonObject(value: unknown): value is JsonObject {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/**
 * Collect every host contract violation instead of throwing on the first. The
 * contract is the published per-mode schema (required/nonempty/type), never a
 * hidden exact fixture value. The field set is what the observer uses to treat
 * an invalid required artifact as missing so a wrong type can never pass. The
 * no-mode negative does not request a result artifact at all.
 */
function artifactViolations(
  artifact: JsonObject,
  scenario: ReasoningScenario,
): ReasoningArtifactViolation[] {
  if (!scenario.mode) return [];
  return reasoningArtifactSchemaViolations(scenario.mode, artifact, scenario.requiredArtifacts);
}

/** Read only a bounded regular file, rejecting symlinks; classify content breaches. */
export function readReasoningResultArtifact(
  path: string,
  scenario: ReasoningScenario,
): ReasoningArtifactRead {
  let descriptor: number | undefined;
  let text: string;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    if (!fstatSync(descriptor).isFile()) throw new Error('reasoning result must be a regular file');
    const buffer = Buffer.alloc(maximumReasoningResultBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const bytesRead = readSync(descriptor, buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > maximumReasoningResultBytes) {
      throw new Error(`reasoning result exceeds ${maximumReasoningResultBytes} bytes`);
    }
    text = buffer.subarray(0, offset).toString('utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { kind: 'artifact', artifact: {}, violations: [] };
    }
    if (error instanceof Error && error.message.startsWith('reasoning result')) {
      return { kind: 'io-failure', error: error.message };
    }
    return {
      kind: 'io-failure',
      error: 'reasoning result must be a readable regular file without symlinks',
    };
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }

  let artifact: unknown;
  try {
    artifact = JSON.parse(text);
  } catch {
    return {
      kind: 'artifact',
      artifact: {},
      violations: scenario.mode
        ? [{ field: '(artifact)', message: 'reasoning result must contain valid JSON' }]
        : [],
    };
  }
  if (!isJsonObject(artifact)) {
    return {
      kind: 'artifact',
      artifact: {},
      violations: scenario.mode
        ? [{ field: '(artifact)', message: 'reasoning result must be a JSON object' }]
        : [],
    };
  }
  return { kind: 'artifact', artifact, violations: artifactViolations(artifact, scenario) };
}

/** The artifact fields whose schema type breaches the host contract. */
export function reasoningArtifactInvalidFields(read: ReasoningArtifactRead): Set<string> {
  return read.kind === 'artifact' ? new Set(read.violations.map(({ field }) => field)) : new Set();
}

/** A single bounded diagnostic for the host artifact contract breaches, if any. */
export function reasoningArtifactError(read: ReasoningArtifactRead): string | undefined {
  if (read.kind !== 'artifact' || read.violations.length === 0) return undefined;
  return `invalid-reasoning-result:${read.violations.map(({ message }) => message).join('; ')}`;
}
