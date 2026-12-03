import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { promptRuleContractIssues } from '@kyrbis/evaluation/benchmarks/prompt-route/prompt-rule-contract';
import { capabilityEvidenceIssues } from '@kyrbis/evaluation/reporting/capability-evidence';
import { fdir } from 'fdir';
import { parse } from 'yaml';
import { supportedAgentNames } from '../../../packages/cli/src/adapters/adapter-registry.js';
import { parseFrontmatterDocument } from '../../../packages/krx/src/lib/contract/frontmatter.js';
import { markdownLinkTargets } from '../../../packages/krx/src/lib/documentation/markdown-links.js';
import { toolCatalogIssues } from '../preflight-tool-catalog.js';
import {
  type DocsManifest,
  documentRouteOwnershipIssues,
  invalidManifestRouteMetadata,
  type ManifestEntry,
  missingCanonicalRouteIds,
} from './preflight-docs-manifest.js';

export {
  documentRouteOwnershipIssues,
  invalidManifestRouteMetadata,
  missingCanonicalRouteIds,
} from './preflight-docs-manifest.js';

interface DocsContext {
  root: string;
  harnessRoot: string;
  check: (condition: unknown, message: string) => void;
}

export function filesUnder(
  directory: string,
  filter: (path: string) => boolean = () => true,
): string[] {
  if (!existsSync(directory)) return [];
  return new fdir({ excludeSymlinks: true })
    .withErrors()
    .withFullPaths()
    .filter((path, isDirectory) => isDirectory || filter(path))
    .crawl(directory)
    .sync()
    .sort();
}

function manifestAliases(entry: ManifestEntry): unknown[] {
  const aliases = entry.kind === 'playbook' ? entry.actionAliases : entry.conceptAliases;
  return Array.isArray(aliases) ? aliases : [];
}

function manifestRoutes(
  docsRoot: string,
  manifest: DocsManifest,
  check: DocsContext['check'],
): Set<string> {
  check(manifest.version === 1, 'krx-harness docs manifest version must be 1');
  const validEntries =
    Boolean(manifest.entries) &&
    typeof manifest.entries === 'object' &&
    !Array.isArray(manifest.entries);
  check(validEntries, 'krx-harness docs manifest entries must be an object');
  const entries = validEntries ? (manifest.entries as Record<string, ManifestEntry>) : {};
  const invalidMetadata = new Set(invalidManifestRouteMetadata(manifest));
  const routed = new Set<string>();
  for (const [name, entry] of Object.entries(entries)) {
    const validEntry = Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry);
    check(validEntry, `docs route ${name} must be an object`);
    check(
      !invalidMetadata.has(name),
      `docs route ${name} has invalid kind or a removed priority field`,
    );
    const routePath = validEntry && typeof entry.path === 'string' ? entry.path.trim() : '';
    const aliases = validEntry ? manifestAliases(entry) : [];
    check(Boolean(routePath), `docs route ${name} has no path`);
    check(aliases.length > 0, `docs route ${name} has no aliases`);
    check(
      aliases.every((alias) => typeof alias === 'string' && alias.trim().length > 0),
      `docs route ${name} has invalid aliases`,
    );
    if (!routePath) continue;
    const target = resolve(docsRoot, routePath);
    check(
      target.startsWith(`${docsRoot}${sep}`),
      `docs route ${name} escapes the apps/docs/site directory`,
    );
    check(existsSync(target), `docs route ${name} points to missing file: ${routePath}`);
    routed.add(target);
  }
  return routed;
}

function checkMarkdownDocs(
  docsRoot: string,
  routed: Set<string>,
  check: DocsContext['check'],
): void {
  for (const path of filesUnder(docsRoot, (file) => extname(file) === '.md')) {
    const name = relative(docsRoot, path);
    const content = readFileSync(path, 'utf8');
    const frontmatter = parseFrontmatterDocument(content);
    check(frontmatter.found, `${name} is missing YAML frontmatter`);
    for (const field of ['title', 'type', 'status', 'updated']) {
      check(frontmatter.metadata.has(field), `${name} is missing frontmatter field: ${field}`);
    }
    if (name !== 'README.md') {
      check(routed.has(path), `${name} is not routed by apps/docs/site/manifest.yaml`);
    }
    for (const link of markdownLinkTargets(content)) {
      const target = link.split('#')[0];
      if (!target || /^(?:https?:|mailto:)/.test(target)) continue;
      check(existsSync(resolve(dirname(path), target)), `${name} has broken link: ${link}`);
    }
  }
}

function checkPortableTemplate(root: string, check: DocsContext['check']): void {
  const allowedTokens = new Set([
    'HARNESS_AGENTS_HOME',
    'HARNESS_HOME',
    'HARNESS_MEMORY_HOME',
    'HARNESS_OWNER',
    'HARNESS_PERSONAL_HOME',
    'HARNESS_REPOSITORY_ROOT',
    'HARNESS_STATE_HOME',
    'PROJECT_KEY',
    'PROJECT_ROOT',
    'DATE',
    'TIMESTAMP',
  ]);
  const hostIdentity = new RegExp(
    String.raw`\b(?:${supportedAgentNames.join('|')})\b|CODEX_HOME|CLAUDE_CONFIG_DIR|OPENCODE_CONFIG_DIR|KIMI_CODE_HOME|DSH_HOME|PI_CODING_AGENT_DIR`,
    'i',
  );
  for (const path of filesUnder(join(root, 'template'))) {
    if (path.includes(`${sep}dist${sep}`) || path.includes(`${sep}__tests__${sep}`)) continue;
    if (statSync(path).size > 250_000) continue;
    const content = readFileSync(path, 'utf8');
    for (const match of content.matchAll(/\{\{([A-Z0-9_]+)\}\}/g)) {
      const token = match[1];
      check(
        token !== undefined && allowedTokens.has(token),
        `unknown template token ${match[0]} in ${relative(root, path)}`,
      );
    }
    // The tool catalog is a machine-validated tool registry (tool-catalog
    // contract tests): tool ids and source URLs such as fx, devin or openclaw
    // are tool identities, not Host identities, and collide with the expanded
    // 48-Host agent name set. Its neutrality is enforced by its own contract.
    if (path.endsWith(join('assets', 'data', 'tool-catalog.yaml'))) continue;
    // `--continue-from` is the host-neutral continuation CLI option; the
    // similarly named Host must not make portable routing documentation fail.
    const neutralContent = content.replaceAll('--continue-from', '');
    check(
      !hostIdentity.test(neutralContent),
      `host-specific identity leaked into portable template: ${relative(root, path)}`,
    );
  }
}

export function checkDocs({ root, harnessRoot, check }: DocsContext): void {
  const capabilityEvidencePath = join(root, 'apps', 'docs', 'site', 'capability-evidence.yaml');
  check(existsSync(capabilityEvidencePath), 'capability evidence matrix is missing');
  if (existsSync(capabilityEvidencePath)) {
    const evidence = parse(readFileSync(capabilityEvidencePath, 'utf8')) as unknown;
    for (const issue of capabilityEvidenceIssues(root, evidence)) check(false, issue);
  }

  const docsRoot = join(harnessRoot, 'docs');
  const manifestPath = join(docsRoot, 'manifest.yaml');
  check(existsSync(manifestPath), 'krx-harness docs manifest is missing');
  if (!existsSync(manifestPath)) return;
  const manifest = parse(readFileSync(manifestPath, 'utf8')) as DocsManifest;
  for (const id of missingCanonicalRouteIds(manifest)) {
    check(false, `krx-harness docs manifest is missing canonical route: ${id}`);
  }
  const routed = manifestRoutes(docsRoot, manifest, check);
  for (const issue of documentRouteOwnershipIssues(docsRoot, manifest)) check(false, issue);
  const promptRulesPath = join(docsRoot, 'prompt-rules.yaml');
  check(existsSync(promptRulesPath), 'prompt rule contract is missing');
  if (existsSync(promptRulesPath)) {
    const contract = parse(readFileSync(promptRulesPath, 'utf8')) as unknown;
    for (const issue of promptRuleContractIssues(root, manifest, contract)) check(false, issue);
  }
  const toolCatalogPath = join(harnessRoot, 'assets', 'data', 'tool-catalog.yaml');
  check(existsSync(toolCatalogPath), 'krx-harness tool catalog is missing');
  if (existsSync(toolCatalogPath)) {
    try {
      const catalog = parse(readFileSync(toolCatalogPath, 'utf8')) as unknown;
      for (const issue of toolCatalogIssues(catalog)) check(false, issue);
    } catch (error) {
      check(false, `krx-harness tool catalog is not valid YAML: ${String(error)}`);
    }
  }
  checkMarkdownDocs(docsRoot, routed, check);
  checkPortableTemplate(root, check);
}
