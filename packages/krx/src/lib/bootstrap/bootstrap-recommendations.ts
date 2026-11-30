import { join } from 'node:path';
import { memoryReference } from '../memory/core/memory-path.js';
import type { BootstrapCoreIdentity, BootstrapMemoryRead } from './bootstrap-memory.js';

export const bootstrapRecommendationLimit = 32;
export const bootstrapBriefRecommendationLimit = 8;

type BootstrapRecommendationReason = 'core-blocked' | 'core-active';

export interface BootstrapRecommendation {
  reference: string;
  reasonCodes: BootstrapRecommendationReason[];
  sources: Array<'core'>;
  status: string | null;
  requiresReverification: boolean;
}

interface BootstrapRecommendationRead {
  recommendations: BootstrapRecommendation[];
  discovered: number;
}

interface RankedRecommendation extends BootstrapRecommendation {
  priority: number;
}

export function recommendedBootstrapReads(
  memoryRoot: string,
  memory: BootstrapMemoryRead,
  reasons: string[],
  limit = bootstrapRecommendationLimit,
): BootstrapRecommendationRead {
  const metadataByReference = new Map(
    memory.metadata.map((document) => [
      `memory:${memoryReference(memoryRoot, join(memoryRoot, document.path))}`,
      document,
    ]),
  );
  // Core carries its own bounded identity so entries beyond the metadata slice
  // keep their status/reverification semantics instead of silently dropping.
  const identityByReference = new Map<string, BootstrapCoreIdentity>(
    (memory.core?.identities ?? []).map((identity) => [identity.reference, identity]),
  );
  const identityOf = (reference: string) =>
    metadataByReference.get(reference) ?? identityByReference.get(reference);
  const byReference = new Map<string, RankedRecommendation>();
  const add = (
    reference: string,
    reason: BootstrapRecommendationReason,
    priority: number,
    source: 'core',
  ) => {
    const metadata = identityOf(reference);
    const existing = byReference.get(reference) ?? {
      reference,
      reasonCodes: [],
      sources: [],
      status: metadata?.status ?? null,
      requiresReverification: metadata?.requiresReverification ?? false,
      priority,
    };
    if (!existing.reasonCodes.includes(reason)) existing.reasonCodes.push(reason);
    if (!existing.sources.includes(source)) existing.sources.push(source);
    existing.priority = Math.max(existing.priority, priority);
    byReference.set(reference, existing);
  };
  for (const reference of memory.core?.references ?? []) {
    const status = identityOf(reference)?.status;
    if (status === 'blocked') add(reference, 'core-blocked', 100, 'core');
    if (status === 'active') add(reference, 'core-active', 90, 'core');
  }
  const ranked = [...byReference.values()].sort(
    (left, right) =>
      right.priority - left.priority || left.reference.localeCompare(right.reference),
  );
  if (ranked.length > limit) {
    reasons.push(`Recommended reads truncated: ${ranked.length} discovered, ${limit} returned`);
  }
  return {
    recommendations: ranked.slice(0, limit).map(({ priority: _, ...item }) => item),
    discovered: ranked.length,
  };
}
