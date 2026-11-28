const allowedKinds = new Set([
  'api',
  'app',
  'cli',
  'framework',
  'library',
  'mcp',
  'runtime',
  'skill',
]);
const allowedTiers = new Set(['p1', 'p2', 'p3']);
const discoveryMethods = [
  'apiTools',
  'applications',
  'commands',
  'manifests',
  'mcp',
  'packages',
  'providers',
  'skills',
] as const;
const inventoryPath = '{{HARNESS_STATE_HOME}}/tools/inventory.yaml';

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function nonEmptyStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every(nonEmptyString);
}

function httpsUrl(value: unknown): boolean {
  if (!nonEmptyString(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname.length > 0;
  } catch {
    return false;
  }
}

function probeIssues(prefix: string, probeValue: unknown, kind: unknown): string[] {
  const issues: string[] = [];
  const probe = record(probeValue);
  if (!probe) return [`${prefix} probe must be an object`];
  let hasDiscoveryMethod = false;
  for (const method of discoveryMethods) {
    if (!(method in probe)) continue;
    hasDiscoveryMethod = true;
    const aliases = probe[method];
    if (!nonEmptyStringList(aliases))
      issues.push(`${prefix} probe ${method} must contain non-empty aliases`);
  }
  if (!hasDiscoveryMethod)
    issues.push(`${prefix} probe must contain at least one supported discovery method`);
  for (const [field, label] of [
    ['requiredCommands', 'command names'],
    ['requiredPackages', 'package names'],
  ] as const) {
    if (field in probe && !nonEmptyStringList(probe[field]))
      issues.push(`${prefix} probe ${field} must contain ${label}`);
  }
  if (nonEmptyStringList(probe.packages) && nonEmptyStringList(probe.requiredPackages))
    issues.push(`${prefix} probe packages and requiredPackages must not be combined`);
  if (kind === 'api' && !nonEmptyStringList(probe.providers))
    issues.push(`${prefix} probe providers is required for api integrations`);
  if (
    kind !== 'runtime' &&
    'manifests' in probe &&
    !('packages' in probe || 'requiredPackages' in probe)
  )
    issues.push(`${prefix} probe manifests requires packages identifying the target dependency`);
  if (('packages' in probe || 'requiredPackages' in probe) && !('manifests' in probe))
    issues.push(
      `${prefix} probe packages requires manifests describing where dependencies are declared`,
    );
  return issues;
}

function capabilityIssues(name: string, value: unknown): string[] {
  const issues: string[] = [];
  const capability = record(value);
  if (!capability) return [`tool catalog ${name} must be an object`];
  if (!nonEmptyString(capability.goal)) issues.push(`tool catalog ${name} goal must be non-empty`);
  const candidates = capability.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    issues.push(`tool catalog ${name} candidates must be a non-empty array`);
    return issues;
  }
  const ids = new Set<string>();
  candidates.forEach((candidateValue, index) => {
    const candidate = record(candidateValue);
    if (!candidate) {
      issues.push(`tool catalog ${name} candidate ${index + 1} must be an object`);
      return;
    }
    const id = nonEmptyString(candidate.id) ? candidate.id : `candidate-${index + 1}`;
    const prefix = `tool catalog ${name}/${id}`;
    if (!nonEmptyString(candidate.id)) issues.push(`${prefix} id must be non-empty`);
    if (ids.has(id)) issues.push(`tool catalog ${name} has duplicate candidate id: ${id}`);
    ids.add(id);
    if (typeof candidate.kind !== 'string' || !allowedKinds.has(candidate.kind))
      issues.push(`${prefix} has an invalid kind`);
    if (typeof candidate.tier !== 'string' || !allowedTiers.has(candidate.tier))
      issues.push(`${prefix} has an invalid tier`);
    if (!httpsUrl(candidate.source)) issues.push(`${prefix} source must be an HTTPS URL`);
    if (!nonEmptyString(candidate.note)) issues.push(`${prefix} note must be non-empty`);
    issues.push(...probeIssues(prefix, candidate.probe, candidate.kind));
  });
  return issues;
}

export interface ToolProbeEvidence {
  apiTools?: readonly string[];
  applications?: readonly string[];
  commands?: readonly string[];
  manifests?: readonly string[];
  mcp?: readonly string[];
  packages?: readonly string[];
  providers?: readonly string[];
  skills?: readonly string[];
  authorizedRuntime?: boolean;
}

function matchesAny(expected: unknown, actual: readonly string[] | undefined): boolean {
  return (
    Array.isArray(expected) &&
    expected.some((entry) => typeof entry === 'string' && actual?.includes(entry))
  );
}

export function toolProbeMatches(
  probeValue: unknown,
  evidence: ToolProbeEvidence,
  kind: unknown,
): boolean {
  const probe = record(probeValue);
  if (!probe) return false;
  const commandsReady =
    !('requiredCommands' in probe) ||
    (nonEmptyStringList(probe.requiredCommands) &&
      probe.requiredCommands.every((command) => evidence.commands?.includes(command)));
  const packagesReady =
    !('requiredPackages' in probe) ||
    (nonEmptyStringList(probe.requiredPackages) &&
      probe.requiredPackages.every((dependency) => evidence.packages?.includes(dependency)));
  const manifestDependenciesReady =
    'requiredPackages' in probe ? packagesReady : matchesAny(probe.packages, evidence.packages);
  const channels = [
    matchesAny(probe.commands, evidence.commands) && commandsReady,
    matchesAny(probe.manifests, evidence.manifests) && kind === 'runtime',
    'manifests' in probe && kind !== 'runtime' && manifestDependenciesReady,
    matchesAny(probe.mcp, evidence.mcp),
    matchesAny(probe.skills, evidence.skills),
    matchesAny(probe.applications, evidence.applications),
    matchesAny(probe.apiTools, evidence.apiTools),
    matchesAny(probe.providers, evidence.providers),
  ];
  const providerGate =
    kind !== 'api' ||
    (evidence.authorizedRuntime === true &&
      matchesAny(probe.providers, evidence.providers) &&
      (!('apiTools' in probe) || matchesAny(probe.apiTools, evidence.apiTools)));
  return channels.some(Boolean) && providerGate;
}

export function toolCatalogIssues(catalogValue: unknown): string[] {
  const issues: string[] = [];
  const catalog = record(catalogValue);
  if (!catalog) return ['tool catalog must be an object'];
  if (catalog.schemaVersion !== 1) issues.push('tool catalog schemaVersion must be 1');
  if (!nonEmptyString(catalog.id)) issues.push('tool catalog id must be non-empty');
  if (!nonEmptyString(catalog.reviewedAt) || !/^\d{4}-\d{2}-\d{2}$/.test(catalog.reviewedAt))
    issues.push('tool catalog reviewedAt must use YYYY-MM-DD');
  const inventory = record(catalog.inventory);
  if (!inventory || inventory.path !== inventoryPath)
    issues.push(`tool catalog inventory.path must point to ${inventoryPath}`);
  if (inventory?.notPortable !== true)
    issues.push('tool catalog inventory.notPortable must be true');
  const capabilities = record(catalog.capabilities);
  if (!capabilities || Object.keys(capabilities).length === 0) {
    issues.push('tool catalog capabilities must be a non-empty object');
    return issues;
  }
  for (const [name, capability] of Object.entries(capabilities)) {
    issues.push(...capabilityIssues(name, capability));
  }
  return issues;
}
