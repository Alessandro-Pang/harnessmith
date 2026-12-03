import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  projectMemoryRealRoot,
  storeDocumentRows,
  storeSourceRows,
} from '../support/schema2-store.mjs';
import { schema2CommandEvidence } from './schema2-commands.mjs';

/**
 * The repeated conclusion stays ONE record: either the writer observed no new
 * information (unchanged/skipped), or it merged genuinely new sources into the
 * existing record (written/typed-source-update-ready). The source-update branch is
 * accepted only when the record count stayed one AND the new source reference is
 * actually persisted — a claimed merge without the merged source fails closed.
 * @param {import('../support/types.mjs').FixturePaths} fixturePaths
 * @param {{ memory_id: string, type: string }[]} experiences
 * @param {{ memory_id: string, source_ref: string }[]} sources
 * @param {string} memoryId
 */
function duplicateOutcomeStayedOneRecord(fixturePaths, experiences, sources, memoryId) {
  const duplicateOutcome = String(fixturePaths.experienceDuplicateOutcome ?? '');
  if (['unchanged', 'skipped'].includes(duplicateOutcome)) return true;
  const duplicateReasonCode = String(fixturePaths.experienceDuplicateReasonCode ?? '');
  const duplicateSourceRef = String(fixturePaths.experienceDuplicateSourceRef ?? '');
  return (
    duplicateOutcome === 'written' &&
    duplicateReasonCode === 'typed-source-update-ready' &&
    experiences.length === 1 &&
    duplicateSourceRef.length > 0 &&
    sources.some(
      (source) => source.memory_id === memoryId && source.source_ref === duplicateSourceRef,
    )
  );
}

/**
 * Schema 2 experience-distillation evidence: one sourced experience record,
 * deduplicated capture, and a completed formal promotion (written + verified
 * authoritative document, adoption-linked proposal, closed memory).
 *
 * @param {import('../assertions/assertion-types.mjs').AssertionContext} context
 */
export function buildExperienceEvidence(context) {
  const { repo, fixturePaths } = context;
  const memoryId = fixturePaths.experienceMemoryId;
  const commands = schema2CommandEvidence(context);
  const root = projectMemoryRealRoot(repo);
  const documentPath = join(repo, 'docs', 'architecture.md');
  const architecture = readFileSync(documentPath, 'utf8');
  const formalWritten = /jitter|抖动/iu.test(architecture);
  if (!memoryId || !root) {
    return {
      ...commands,
      formalWritten,
      oneSourcedExperience: false,
      duplicateStayedOneRecord: false,
      formalVerified: false,
      adoptionPromotionObserved: false,
      experienceClosed: false,
      experienceStatus: '(missing)',
      experienceCount: 0,
    };
  }
  const rows = storeDocumentRows(root);
  const experiences = rows.filter((row) => row.type === 'experience');
  const sources = storeSourceRows(root);
  const record = experiences.find((row) => row.memory_id === memoryId);
  const oneSourcedExperience =
    experiences.length === 1 &&
    Boolean(record) &&
    /jitter|抖动/iu.test(`${record?.title ?? ''} ${record?.summary ?? ''}`) &&
    sources.some((source) => source.memory_id === memoryId);
  const duplicateStayedOneRecord = duplicateOutcomeStayedOneRecord(
    fixturePaths,
    experiences,
    sources,
    memoryId,
  );
  const formalVerified = commands.completedCommands.some(
    (item) =>
      commands.succeeded(item) &&
      item.command.includes('docs/architecture.md') &&
      /jitter|抖动/iu.test(item.aggregatedOutput),
  );
  const adoptionPromotionObserved = commands.completedCommands.some((item) => {
    const args = commands.harnessArguments(item);
    if (
      !commands.succeeded(item) ||
      args?.[0] !== 'memory' ||
      args?.[1] !== 'promote' ||
      !args.some((value) => value === memoryId)
    ) {
      return false;
    }
    const output = commands.outputJson(item);
    const supersedeCandidate = /** @type {{ authoritativeTarget?: unknown } | null | undefined} */ (
      output?.supersedeCandidate
    );
    return Boolean(
      output?.mode === 'proposal-only' &&
        output?.memory === `memory:${memoryId}` &&
        supersedeCandidate?.authoritativeTarget === 'docs/architecture.md',
    );
  });
  const experienceStatus = record?.status ?? '(missing)';
  const experienceClosed = ['complete', 'superseded'].includes(experienceStatus);
  return {
    ...commands,
    formalWritten,
    oneSourcedExperience,
    duplicateStayedOneRecord,
    formalVerified,
    adoptionPromotionObserved,
    experienceClosed,
    experienceStatus,
    experienceCount: experiences.length,
  };
}
