import { join } from 'node:path';
import { parse } from 'yaml';
import type { Runtime } from '../../types.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { toolCatalogIssues } from './catalog.js';
import type { ToolCapability, ToolCatalogData } from './model.js';

export function loadToolCatalog(runtime: Runtime): ToolCatalogData {
  const path = join(runtime.harnessRoot, 'assets', 'data', 'tool-catalog.yaml');
  const value = parse(
    readBoundedRegularFile(path, { maxBytes: 256 * 1024, subject: 'Tool catalog' }).content,
  ) as unknown;
  const issues = toolCatalogIssues(value);
  if (issues.length > 0) throw new Error(`Tool catalog is invalid: ${issues.join('; ')}`);
  return value as ToolCatalogData;
}

export function requireToolCapability(
  catalog: ToolCatalogData,
  capability: string,
): ToolCapability {
  // Own properties only: `constructor`, `toString` and `__proto__` must produce the
  // documented unknown-capability error instead of an inherited function.
  const match = Object.hasOwn(catalog.capabilities, capability)
    ? catalog.capabilities[capability]
    : undefined;
  if (!match) {
    const legal = Object.keys(catalog.capabilities).sort().join(', ');
    throw new Error(`Unknown tool capability: ${capability}. Valid capabilities: ${legal}`);
  }
  return match;
}
