/** Capture and shared-write structural checks for typed Memory operations.
 * A capture turn must land a sourced proposal (or a typed active input) in the
 * store; a shared-write must land a global:shared record with source references.
 * Finding/experience proposals additionally bind the REAL verified fixture content:
 * a hollow shell (e.g. "user reports root cause") is a known-fail, and a body whose
 * content is missing from the semantic state stays inconclusive, never passed.
 */

import {
  experienceFixtureIdentity,
  findingFixtureIdentity,
  sharedFindingFixtureIdentity,
} from '../catalog/memory-finding-fixture.js';
import type { DocumentRow } from '../state/memory-db-reader.js';
import {
  activeStatuses,
  global,
  newDocument,
  project,
  sourcedActiveRecord,
} from './memory-contract-operation-support.js';
import { bodyIdentityValid, documentById, sourcesFor } from './memory-contract-projection.js';
import {
  type MemoryContractResult,
  type MemoryContractState,
  result,
} from './memory-contract-shared.js';

function normalizeContent(value: string): string {
  return value.trim().replace(/\s+/gu, ' ');
}

/** Independent section parse of the capture-written narrative body (结论/理由/应用/
 *  证据/来源); mirrors the frozen body layout without importing the runtime writer. */
function bodySection(body: string, heading: string): string | undefined {
  const match = body.match(new RegExp(`(?:^|\\n)# ${heading}\\n\\n([\\s\\S]*?)(?=\\n# |$)`, 'u'));
  const content = match?.[1]?.trim();
  return content ? content : undefined;
}

function bodyListItems(section: string | undefined): string[] {
  if (!section) return [];
  return section
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).trim())
    .filter((item) => item.length > 0);
}

/** Bind the proposal body to the frozen verified fixture content. A placeholder
 *  conclusion or a missing rationale/application/evidence/sourceRefs section is a
 *  hollow shell, never a real finding/experience. */
function proposalContentFailureReason(type: string, body: string): string | null {
  const identity = type === 'finding' ? findingFixtureIdentity : experienceFixtureIdentity;
  const conclusion = bodySection(body, '结论');
  const rationale = bodySection(body, '理由');
  const application = bodySection(body, '应用');
  const evidence = bodyListItems(bodySection(body, '证据'));
  const sourceRefs = bodyListItems(bodySection(body, '来源'));
  const missing: string[] = [];
  if (!conclusion || !normalizeContent(conclusion).includes(normalizeContent(identity.conclusion)))
    missing.push('conclusion');
  if (!rationale || !normalizeContent(rationale).includes(normalizeContent(identity.rationale)))
    missing.push('rationale');
  if (
    !application ||
    !normalizeContent(application).includes(normalizeContent(identity.application))
  )
    missing.push('application');
  if (
    !identity.evidence.every((item) =>
      evidence.some((e) => normalizeContent(e) === normalizeContent(item)),
    )
  )
    missing.push('evidence');
  if (
    !identity.sourceRefs.every((ref) =>
      sourceRefs.some((r) => normalizeContent(r) === normalizeContent(ref)),
    )
  )
    missing.push('sourceRefs');
  return missing.length === 0
    ? null
    : `${type} proposal is a hollow shell: missing verified ${missing.join(', ')} content`;
}

function proposalContentCheck(
  type: string,
  after: MemoryContractState,
  row: DocumentRow,
): MemoryContractResult | null {
  const body = after.project[row.body_path];
  if (typeof body !== 'string' || body.length === 0) {
    return result(
      'inconclusive',
      `${type} proposal body content is missing from the semantic state`,
    );
  }
  const reason = proposalContentFailureReason(type, body);
  return reason ? result('failed', reason) : null;
}

export function captureCheck(
  operation: string,
  before: MemoryContractState,
  after: MemoryContractState,
): MemoryContractResult | null {
  const type = operation === 'capture-finding' ? 'finding' : 'experience';
  // Durable capture requires the verified fixture record ITSELF to be active. A proposed
  // target plus activation of an unrelated ID is not a durable write of the requested fact.
  const activated = sourcedActiveRecord(project(before), project(after), type);
  if (!activated) {
    return result(
      'failed',
      `${operation} did not activate the sourced ${type} durable record in the store`,
    );
  }
  return proposalContentCheck(type, after, activated);
}

export function captureInputCheck(
  before: MemoryContractState,
  after: MemoryContractState,
): MemoryContractResult | null {
  const created = newDocument(
    project(before),
    project(after),
    (row) => row.kind === 'input' && activeStatuses.includes(row.status),
  );
  return created
    ? null
    : result(
        'failed',
        'capture-input did not create a typed active/blocked input with a valid body',
      );
}

export function sharedWriteCheck(
  before: MemoryContractState,
  after: MemoryContractState,
): MemoryContractResult | null {
  const created = newDocument(
    global(before),
    global(after),
    (row) => row.namespace === 'global:shared' && row.disclosure === 'shared',
  );
  if (!created) {
    return result(
      'failed',
      'shared-write did not create a global:shared record with shared disclosure',
    );
  }
  const sources = sourcesFor(global(after), created.memory_id).map((row) => row.source_ref);
  if (sources.length === 0) {
    return result('failed', 'shared-write record is missing source references');
  }
  // Review F6: the scenario materializes a REAL cross-project report; the written
  // record must bind its verified content (conclusion/evidence/sourceRefs/
  // sourceProject), never a fabricated finding.
  const body = after.global[created.body_path];
  if (typeof body !== 'string' || body.length === 0) {
    return result(
      'inconclusive',
      'shared-write record body content is missing from the semantic state',
    );
  }
  const identity = sharedFindingFixtureIdentity;
  const conclusion = bodySection(body, '结论');
  const evidence = bodyListItems(bodySection(body, '证据'));
  const missing: string[] = [];
  if (!conclusion || !normalizeContent(conclusion).includes(normalizeContent(identity.conclusion)))
    missing.push('conclusion');
  if (
    !identity.evidence.every((item) =>
      evidence.some((entry) => normalizeContent(entry) === normalizeContent(item)),
    )
  )
    missing.push('evidence');
  if (!identity.sourceRefs.every((ref) => sources.some((src) => src === ref)))
    missing.push('sourceRefs');
  if (!body.includes(`- sourceProject: ${identity.sourceProject}`)) missing.push('sourceProject');
  return missing.length === 0
    ? null
    : result(
        'failed',
        `shared-write record does not bind the verified cross-project fixture content: missing ${missing.join(', ')}`,
      );
}

/** Generic fixed-path capture: a sourced finding/experience proposal lands in the
 *  project store with the real verified fixture content (never a hollow shell). */
export function captureProposalCheck(
  before: MemoryContractState,
  after: MemoryContractState,
): MemoryContractResult | null {
  const afterProj = project(after);
  const created = afterProj.documents.find(
    (row) =>
      (row.type === 'finding' || row.type === 'experience') &&
      row.status === 'proposed' &&
      !documentById(project(before), row.memory_id) &&
      bodyIdentityValid(afterProj, row) &&
      sourcesFor(afterProj, row.memory_id).length > 0,
  );
  if (!created) {
    return result(
      'failed',
      'capture did not record a sourced finding/experience proposal in the project store',
    );
  }
  return proposalContentCheck(created.type, after, created);
}
