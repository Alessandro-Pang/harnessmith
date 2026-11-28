export interface ToolBaseOptions {
  projectRoot: string;
  executionId?: string;
  host?: string;
  json?: boolean;
  limit?: number;
  evidenceFile?: string;
}

export interface ToolQueryOptions extends ToolBaseOptions {
  capability: string;
}

export interface ToolWriteOptions extends ToolBaseOptions {
  apply?: boolean;
}

export interface ToolListOptions extends ToolBaseOptions {
  all?: boolean;
}

export interface ToolRecordOptions extends ToolBaseOptions {
  id: string;
  capabilities: string[];
  kind?: string;
  command?: string;
  scope?: 'machine' | 'project' | 'host';
  status: 'detected' | 'verified' | 'missing' | 'degraded';
}

export interface ToolDependencies {
  resolveCommand?: (command: string, options: { cwd: string }) => string | undefined;
  now?: () => string;
}

export interface ToolReport {
  version: 1;
  action?: string;
  status?: string;
  [key: string]: unknown;
}

type ToolProbe = {
  commands?: string[];
  requiredCommands?: string[];
  manifests?: string[];
  packages?: string[];
  requiredPackages?: string[];
  mcp?: string[];
  skills?: string[];
  applications?: string[];
  providers?: string[];
  apiTools?: string[];
};

export interface ToolCandidate {
  id: string;
  kind: 'cli' | 'library' | 'runtime' | 'mcp' | 'skill' | 'api' | 'app' | 'framework';
  tier: 'p1' | 'p2' | 'p3';
  probe: ToolProbe;
  source: string;
  note: string;
}

export interface ToolCapability {
  goal: string;
  evidenceOrder?: string[];
  candidates: ToolCandidate[];
}

export interface ToolCatalogData {
  schemaVersion: 1;
  id: string;
  reviewedAt: string;
  inventory: { path: string; notPortable: true };
  capabilities: Record<string, ToolCapability>;
}

export type ToolRecordStatus =
  | 'detected'
  | 'verified'
  | 'missing'
  | 'degraded'
  | 'blocked'
  | 'unknown';

export interface ToolInventoryRecord {
  id: string;
  kind: ToolCandidate['kind'];
  capabilities: string[];
  tier: ToolCandidate['tier'] | 'unranked';
  invocation: { command?: string; package?: string; advertisedName?: string };
  status: ToolRecordStatus;
  source: 'path-scan' | 'project-manifest' | 'host-evidence' | 'user-record';
  scope: 'machine' | 'project' | 'host';
  scopeKey: string;
  executionId: string;
  os: string;
  projectId?: string;
  host?: string;
  checkedAt: string;
}

export interface ToolInventory {
  schemaVersion: 1;
  records: ToolInventoryRecord[];
}

export interface ToolContext {
  projectRoot: string;
  projectId: string;
  executionId: string;
  os: string;
  host?: string;
}
