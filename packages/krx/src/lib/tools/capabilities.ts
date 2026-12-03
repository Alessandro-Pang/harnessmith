import type { Runtime } from '../../types.js';
import { loadToolCatalog, requireToolCapability } from './catalog-loader.js';
import type { ToolReport } from './model.js';

/**
 * Read-only projection of the legal capability id/goal/probe entries from the
 * tool catalog. An optional capability narrows the report to one entry; an
 * unknown capability fails closed and lists the legal values. Nothing is probed
 * or written here.
 */
export function toolCapabilitiesReport(
  runtime: Runtime,
  options: { capability?: string } = {},
): ToolReport {
  const catalog = loadToolCatalog(runtime);
  if (options.capability !== undefined) requireToolCapability(catalog, options.capability);
  const names =
    options.capability !== undefined
      ? [options.capability]
      : Object.keys(catalog.capabilities).sort();
  const capabilities = names.map((name) => {
    const capability = requireToolCapability(catalog, name);
    return {
      id: name,
      goal: capability.goal,
      ...(capability.evidenceOrder ? { evidenceOrder: capability.evidenceOrder } : {}),
      candidates: capability.candidates.map((candidate) => ({
        id: candidate.id,
        kind: candidate.kind,
        tier: candidate.tier,
        probe: candidate.probe,
        source: candidate.source,
        note: candidate.note,
      })),
    };
  });
  return {
    version: 1,
    action: 'capabilities',
    catalog: { id: catalog.id, reviewedAt: catalog.reviewedAt },
    total: capabilities.length,
    capabilities,
  };
}
