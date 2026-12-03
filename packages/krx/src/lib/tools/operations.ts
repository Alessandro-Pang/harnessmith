import type { Io, Runtime } from '../../types.js';
import { loadToolCatalog, requireToolCapability } from './catalog-loader.js';
import { assertToolIdentifier, inventoryRecord, toolContext } from './context.js';
import { candidateAvailable, scanToolCandidate } from './discovery.js';
import { readToolInventory, recordsForContext, updateToolInventory } from './inventory.js';
import type {
  ToolBaseOptions,
  ToolCapability,
  ToolDependencies,
  ToolInventoryRecord,
  ToolQueryOptions,
  ToolRecordOptions,
  ToolReport,
  ToolWriteOptions,
} from './model.js';
import { paginateToolResults, resolveToolLimit } from './pagination.js';

function comparedRecords(
  capability: ToolCapability,
  records: ToolInventoryRecord[],
): ToolInventoryRecord[] {
  const tiers = new Map(capability.candidates.map((candidate) => [candidate.id, candidate.tier]));
  const order = capability.evidenceOrder ?? [];
  const statusRank = { verified: 0, detected: 1 } as const;
  return [...records].sort((left, right) => {
    const exact = order.indexOf(left.id) - order.indexOf(right.id);
    if (order.includes(left.id) && order.includes(right.id) && exact !== 0) return exact;
    const leftStatus = statusRank[left.status as keyof typeof statusRank] ?? 2;
    const rightStatus = statusRank[right.status as keyof typeof statusRank] ?? 2;
    if (leftStatus !== rightStatus) return leftStatus - rightStatus;
    const tierDiff = (tiers.get(left.id) ?? 'unranked').localeCompare(
      tiers.get(right.id) ?? 'unranked',
    );
    return tierDiff || left.id.localeCompare(right.id);
  });
}

export function selectToolReport(runtime: Runtime, options: ToolQueryOptions, io: Io): ToolReport {
  const catalog = loadToolCatalog(runtime);
  const capability = requireToolCapability(catalog, options.capability);
  const inventory = readToolInventory(runtime);
  const context = toolContext(options.projectRoot, options.executionId, options.host);
  const byId = new Map<string, ToolInventoryRecord>();
  for (const record of recordsForContext(inventory, context).filter(candidateAvailable)) {
    if (!record.capabilities.includes(options.capability)) continue;
    const current = byId.get(record.id);
    if (!current) byId.set(record.id, record);
    else {
      const latest = [current, record]
        .sort((left, right) => left.checkedAt.localeCompare(right.checkedAt))
        .at(-1);
      if (latest) byId.set(record.id, latest);
    }
  }
  const ranked = comparedRecords(capability, [...byId.values()]);
  const { page, total, returned, truncated, nextCursor } = paginateToolResults(
    ranked,
    resolveToolLimit(options.limit),
  );
  if (page.length > 0) {
    const report = {
      version: 1 as const,
      action: 'select',
      capability: options.capability,
      status: 'selected',
      total,
      returned,
      truncated,
      nextCursor,
      candidates: page,
    };
    io.log(
      options.json
        ? JSON.stringify(report, null, 2)
        : page.map((entry) => `${entry.id} ${entry.status} ${entry.scope}`).join('\n'),
    );
    return report;
  }
  const unknown = capability.candidates
    .slice(0, resolveToolLimit(options.limit))
    .map((candidate) => ({
      id: candidate.id,
      kind: candidate.kind,
      tier: candidate.tier,
      status: 'unknown',
      source: candidate.source,
    }));
  const shown = unknown.slice(0, 3);
  const nextAction = {
    command: `krx tools refresh ${options.capability} --json`,
    reason: 'No matching current inventory record exists; review the proposal before applying it',
  };
  const report = {
    version: 1 as const,
    action: 'select',
    capability: options.capability,
    status: 'discovery-required',
    matches: [],
    total: capability.candidates.length,
    returned: shown.length,
    truncated: capability.candidates.length > shown.length,
    nextCursor: null,
    candidates: shown,
    nextAction,
  };
  io.log(options.json ? JSON.stringify(report, null, 2) : nextAction.command);
  return report;
}

interface ScannedTools {
  observations: ToolInventoryRecord[];
  report: ToolReport & {
    matches: ToolInventoryRecord[];
    observations: ToolInventoryRecord[];
    truncated: boolean;
  };
}

function scanTools(
  runtime: Runtime,
  options: ToolBaseOptions & { capability?: string },
  dependencies?: ToolDependencies,
): ScannedTools {
  const catalog = loadToolCatalog(runtime);
  const capability = options.capability;
  if (capability) requireToolCapability(catalog, capability);
  const observations = Object.entries(catalog.capabilities)
    .filter(([name]) => !capability || name === capability)
    .flatMap(([name, value]) =>
      value.candidates.flatMap((candidate) =>
        scanToolCandidate(runtime, candidate, { ...options, capability: name }, dependencies),
      ),
    );
  const matches = observations.filter(candidateAvailable);
  const publicLimit = resolveToolLimit(options.limit);
  const report: ScannedTools['report'] = {
    version: 1,
    action: 'check',
    ...(capability ? { capability } : {}),
    status: matches.length > 0 ? 'matched' : 'missing',
    matches: matches.slice(0, publicLimit),
    observations: observations.slice(0, publicLimit),
    truncated: observations.length > publicLimit,
  };
  if (matches.length === 0 && capability) {
    const preferred = catalog.capabilities[capability]?.candidates.find(
      (entry) => entry.tier === 'p1',
    );
    if (preferred) report.recommendation = { id: preferred.id, source: preferred.source };
  }
  return { observations, report };
}

export function checkToolReport(
  runtime: Runtime,
  options: ToolBaseOptions & { capability?: string },
  io: Io,
  dependencies?: ToolDependencies,
): ToolReport {
  const result = scanTools(runtime, options, dependencies);
  io.log(
    options.json
      ? JSON.stringify(result.report, null, 2)
      : `matched=${result.report.matches.length} truncated=${result.report.truncated}`,
  );
  return result.report;
}

export function refreshToolReport(
  runtime: Runtime,
  options: ToolWriteOptions & { capability?: string },
  io: Io,
  dependencies?: ToolDependencies,
): ToolReport {
  const result = scanTools(runtime, options, dependencies);
  const updated = updateToolInventory(runtime, result.observations, options.apply === true);
  const report = { ...result.report, action: updated.action, changes: updated.changes };
  io.log(
    options.json
      ? JSON.stringify(report, null, 2)
      : `${updated.action} changes=${updated.changes.length}`,
  );
  return report;
}

export function listToolReport(
  runtime: Runtime,
  options: ToolBaseOptions,
  all: boolean,
): ToolInventoryRecord[] {
  const inventory = readToolInventory(runtime);
  const context = toolContext(options.projectRoot, options.executionId, options.host);
  return comparedRecords(
    { goal: '', candidates: [] },
    recordsForContext(inventory, context).filter((entry) => all || candidateAvailable(entry)),
  );
}

export function recordToolReport(runtime: Runtime, options: ToolRecordOptions): ToolReport {
  const id = assertToolIdentifier(options.id, 'Tool id');
  if (!['detected', 'verified', 'missing', 'degraded'].includes(options.status))
    throw new Error('Tool status must be detected, verified, missing, or degraded');
  if (options.scope && !['machine', 'project', 'host'].includes(options.scope))
    throw new Error('Tool scope must be machine, project, or host');
  if (options.capabilities.length === 0) throw new Error('At least one capability is required');
  const catalog = loadToolCatalog(runtime);
  const existing = Object.values(catalog.capabilities)
    .flatMap((entry) => entry.candidates)
    .find((entry) => entry.id === id);
  for (const capability of options.capabilities)
    assertToolIdentifier(capability, 'Tool capability');
  const kind = (options.kind ?? existing?.kind ?? 'cli') as ToolInventoryRecord['kind'];
  if (!['cli', 'library', 'runtime', 'mcp', 'skill', 'api', 'app', 'framework'].includes(kind))
    throw new Error(`Unsupported tool kind: ${kind}`);
  const scope = options.scope ?? (options.host ? 'host' : 'machine');
  if (scope === 'host' && !options.host) throw new Error('Host scope requires --host');
  const command = options.command ?? id;
  if (
    [...command].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) ||
    command.length > 128
  )
    throw new Error('Tool command is invalid');
  const context = toolContext(options.projectRoot, options.executionId, options.host);
  const record = inventoryRecord(context, {
    id,
    kind,
    capabilities: existing
      ? [...new Set([...options.capabilities])].sort()
      : [...options.capabilities],
    tier: existing?.tier ?? 'unranked',
    invocation: { command },
    status: options.status,
    source: 'user-record',
    scope,
    checkedAt: new Date().toISOString(),
  });
  const updated = updateToolInventory(runtime, [record], true);
  return { version: 1, action: 'recorded', record, changes: updated.changes };
}
