import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  toolCatalogIssues,
  toolProbeMatches,
} from '../../../../scripts/preflight/preflight-tool-catalog.js';

export function coverToolCatalog(): void {
  const repository = join(import.meta.dirname, '..', '..', '..', '..');
  const catalog = parse(
    readFileSync(
      join(repository, 'template/skills/krx-harness/assets/data/tool-catalog.yaml'),
      'utf8',
    ),
  ) as {
    capabilities: Record<
      string,
      { candidates: Array<{ id: string; kind: string; probe: unknown }> }
    >;
  };
  assert.deepEqual(toolCatalogIssues(catalog), []);
  const find = (capability: string, id: string) => {
    const candidate = catalog.capabilities[capability]?.candidates.find((entry) => entry.id === id);
    assert.ok(candidate);
    return candidate;
  };

  const playwright = find('browser-e2e', 'playwright');
  assert.equal(
    toolProbeMatches(playwright.probe, { packages: ['@playwright/test'] }, playwright.kind),
    true,
  );
  assert.equal(
    toolProbeMatches(playwright.probe, { commands: ['playwright'] }, playwright.kind),
    true,
  );
  assert.equal(toolProbeMatches(playwright.probe, {}, playwright.kind), false);

  const yq = find('yaml', 'yq-kislyuk');
  assert.equal(toolProbeMatches(yq.probe, { commands: ['yq'] }, yq.kind), false);
  assert.equal(toolProbeMatches(yq.probe, { commands: ['yq', 'jq'] }, yq.kind), true);

  const versions = find('runtime-manager', 'version-files');
  assert.equal(toolProbeMatches(versions.probe, { manifests: ['.nvmrc'] }, versions.kind), true);
  assert.equal(toolProbeMatches({}, {}, 'runtime'), false);

  const mcp = find('library-docs', 'context7-mcp');
  assert.equal(toolProbeMatches(mcp.probe, { mcp: ['context7'] }, mcp.kind), true);
  const cli = find('browser-authenticated', 'ego-lite');
  assert.equal(toolProbeMatches(cli.probe, { skills: ['ego-browser'] }, cli.kind), true);
  const app = find('computer-use', 'ui-tars-desktop');
  assert.equal(toolProbeMatches(app.probe, { applications: ['UI-TARS'] }, app.kind), true);

  const api = find('computer-use', 'anthropic-computer-use');
  const apiEvidence = {
    providers: ['anthropic'],
    apiTools: ['computer_toolset_20260801'],
    authorizedRuntime: true,
  };
  assert.equal(toolProbeMatches(api.probe, apiEvidence, api.kind), true);
  assert.equal(
    toolProbeMatches(api.probe, { ...apiEvidence, authorizedRuntime: false }, api.kind),
    false,
  );
  assert.equal(
    toolProbeMatches(api.probe, { ...apiEvidence, providers: ['openai'] }, api.kind),
    false,
  );
  assert.equal(toolProbeMatches(api.probe, { ...apiEvidence, apiTools: [] }, api.kind), false);

  assert.equal(toolCatalogIssues(null)[0], 'tool catalog must be an object');
  assert.ok(toolCatalogIssues({}).length > 0);
}
