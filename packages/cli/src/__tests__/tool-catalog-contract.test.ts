import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { parse } from 'yaml';
import {
  toolCatalogIssues,
  toolProbeMatches,
} from '../../../../scripts/preflight/preflight-tool-catalog.js';

const validCandidate = {
  id: 'ripgrep',
  kind: 'cli',
  tier: 'p1',
  probe: { commands: ['rg'] },
  source: 'https://github.com/BurntSushi/ripgrep',
  note: 'Fast text search.',
};

const validCatalog = {
  schemaVersion: 1,
  id: 'test-tool-catalog',
  reviewedAt: '2026-11-28',
  inventory: {
    path: '{{HARNESS_STATE_HOME}}/tools/inventory.yaml',
    notPortable: true,
  },
  capabilities: {
    'content-search': {
      goal: 'Search content.',
      candidates: [validCandidate],
    },
  },
};

test('tool catalog accepts a complete capability and supported discovery metadata', () => {
  assert.deepEqual(toolCatalogIssues(validCatalog), []);
});

test('tool catalog rejects root and candidate contract drift with precise paths', () => {
  const issues = toolCatalogIssues({
    ...validCatalog,
    schemaVersion: 2,
    reviewedAt: 'unknown',
    inventory: { path: '/tmp/inventory.yaml', notPortable: false },
    capabilities: {
      'content-search': {
        goal: '',
        candidates: [
          {
            ...validCandidate,
            kind: 'executable',
            tier: 'best',
            source: 'file:///usr/bin/rg',
            note: '',
          },
        ],
      },
    },
  });

  for (const expected of [
    'tool catalog schemaVersion must be 1',
    'tool catalog reviewedAt must use YYYY-MM-DD',
    'tool catalog inventory.path must point to {{HARNESS_STATE_HOME}}/tools/inventory.yaml',
    'tool catalog inventory.notPortable must be true',
    'tool catalog content-search goal must be non-empty',
    'tool catalog content-search/ripgrep has an invalid kind',
    'tool catalog content-search/ripgrep has an invalid tier',
    'tool catalog content-search/ripgrep source must be an HTTPS URL',
    'tool catalog content-search/ripgrep note must be non-empty',
  ])
    assert.ok(issues.includes(expected), `missing issue: ${expected}`);
});

test('tool catalog rejects duplicate IDs within one capability', () => {
  const issues = toolCatalogIssues({
    ...validCatalog,
    capabilities: {
      'content-search': {
        goal: 'Search content.',
        candidates: [validCandidate, { ...validCandidate, note: 'Duplicate.' }],
      },
    },
  });

  assert.ok(issues.includes('tool catalog content-search has duplicate candidate id: ripgrep'));
});

test('tool catalog rejects malformed probes', () => {
  for (const [probe, expected] of [
    [{ commands: [] }, 'probe commands must contain non-empty aliases'],
    [{ commmands: ['rg'] }, 'probe must contain at least one supported discovery method'],
    [{ commands: ['rg', 7] }, 'probe commands must contain non-empty aliases'],
  ] as const) {
    const issues = toolCatalogIssues({
      ...validCatalog,
      capabilities: {
        'content-search': {
          goal: 'Search content.',
          candidates: [{ ...validCandidate, probe }],
        },
      },
    });
    assert.ok(
      issues.some((issue) => issue.includes(expected)),
      `missing ${expected}: ${issues.join(', ')}`,
    );
  }
});

test('tool catalog requires provider identity for APIs and target packages for framework manifests', () => {
  const issues = toolCatalogIssues({
    ...validCatalog,
    capabilities: {
      'vendor-api': {
        goal: 'Call a vendor.',
        candidates: [
          {
            ...validCandidate,
            id: 'vendor-api',
            kind: 'api',
            probe: { commands: ['curl'] },
          },
        ],
      },
      framework: {
        goal: 'Use a framework.',
        candidates: [
          {
            ...validCandidate,
            id: 'framework',
            kind: 'framework',
            probe: { manifests: ['package.json'], commands: ['curl'] },
          },
        ],
      },
    },
  });

  assert.ok(
    issues.includes(
      'tool catalog vendor-api/vendor-api probe providers is required for api integrations',
    ),
  );
  assert.ok(
    issues.includes(
      'tool catalog framework/framework probe manifests requires packages identifying the target dependency',
    ),
  );
});

test('tool catalog validates required command and package dependencies', () => {
  const issues = toolCatalogIssues({
    ...validCatalog,
    capabilities: {
      'content-search': {
        goal: 'Search content.',
        candidates: [
          {
            ...validCandidate,
            probe: {
              commands: ['rg'],
              requiredCommands: [],
              manifests: ['package.json'],
              packages: ['yaml'],
              requiredPackages: [],
            },
          },
        ],
      },
    },
  });

  assert.ok(
    issues.includes(
      'tool catalog content-search/ripgrep probe requiredCommands must contain command names',
    ),
  );
  assert.ok(
    issues.includes(
      'tool catalog content-search/ripgrep probe requiredPackages must contain package names',
    ),
  );
});

type DistributedCandidate = {
  id: string;
  probe?: {
    commands?: string[];
    requiredCommands?: string[];
    providers?: string[];
  };
};

type DistributedCatalog = {
  capabilities: Record<string, { evidenceOrder?: string[]; candidates: DistributedCandidate[] }>;
};

function distributedCatalog(): DistributedCatalog {
  const repository = join(import.meta.dirname, '..', '..', '..', '..');
  return parse(
    readFileSync(
      join(repository, 'template/skills/agent-harness/assets/data/tool-catalog.yaml'),
      'utf8',
    ),
  ) as DistributedCatalog;
}

function distributedCandidate(
  catalog: DistributedCatalog,
  capability: string,
  id: string,
): DistributedCandidate {
  const candidate = catalog.capabilities[capability]?.candidates.find((entry) => entry.id === id);
  assert.ok(candidate, `missing distributed candidate ${capability}/${id}`);
  return candidate;
}

test('distributed command probes separate aliases from required dependencies', () => {
  const catalog = distributedCatalog();
  assert.deepEqual(distributedCandidate(catalog, 'yaml', 'yq-kislyuk').probe?.commands, ['yq']);
  assert.deepEqual(distributedCandidate(catalog, 'yaml', 'yq-kislyuk').probe?.requiredCommands, [
    'jq',
  ]);
  assert.deepEqual(distributedCandidate(catalog, 'http-request', 'curlie').probe?.commands, [
    'curlie',
  ]);
  assert.deepEqual(
    distributedCandidate(catalog, 'http-request', 'curlie').probe?.requiredCommands,
    ['curl'],
  );
  assert.deepEqual(distributedCandidate(catalog, 'json', 'runtime-json').probe?.commands, [
    'node',
    'python3',
  ]);
});

test('distributed provider probes cannot confuse different products', () => {
  const catalog = distributedCatalog();
  assert.deepEqual(
    distributedCandidate(catalog, 'computer-use', 'anthropic-computer-use').probe?.providers,
    ['anthropic'],
  );
  assert.deepEqual(
    distributedCandidate(catalog, 'computer-use', 'openai-computer-use').probe?.providers,
    ['openai'],
  );
  assert.deepEqual(
    distributedCandidate(catalog, 'computer-use', 'ui-tars-desktop').probe?.commands,
    undefined,
  );
  assert.ok(distributedCandidate(catalog, 'computer-use', 'agent-tars'));
  assert.ok(distributedCandidate(catalog, 'sandbox-computer', 'e2b-desktop'));
  assert.ok(distributedCandidate(catalog, 'sandbox-computer', 'daytona-desktop'));
});

test('tool catalog rejects mixed alternative and required package sets', () => {
  const issues = toolCatalogIssues({
    ...validCatalog,
    capabilities: {
      'content-search': {
        goal: 'Search content.',
        candidates: [
          {
            ...validCandidate,
            probe: {
              manifests: ['package.json'],
              packages: ['yaml'],
              requiredPackages: ['js-yaml'],
            },
          },
        ],
      },
    },
  });

  assert.ok(
    issues.includes(
      'tool catalog content-search/ripgrep probe packages and requiredPackages must not be combined',
    ),
  );
});

test('project-local Playwright matching does not require a global CLI', () => {
  const candidate = distributedCandidate(distributedCatalog(), 'browser-e2e', 'playwright');
  assert.equal(
    toolProbeMatches(candidate.probe, { commands: [], packages: ['@playwright/test'] }, 'library'),
    true,
  );
});

test('Appium driver matching requires its driver even when the server CLI is present', () => {
  const candidate = distributedCandidate(distributedCatalog(), 'desktop-automation', 'appium-mac2');
  assert.equal(
    toolProbeMatches(candidate.probe, { commands: ['appium'], packages: [] }, 'framework'),
    false,
  );
  assert.equal(
    toolProbeMatches(
      candidate.probe,
      { commands: ['appium'], packages: ['appium', 'appium-mac2-driver'] },
      'framework',
    ),
    true,
  );
});

test('Lume alone never identifies the Cua desktop driver', () => {
  const candidate = distributedCandidate(distributedCatalog(), 'computer-use', 'cua-driver');
  assert.deepEqual(candidate.probe?.commands, ['cua']);
  assert.equal(toolProbeMatches(candidate.probe, { commands: ['lume'] }, 'cli'), false);
  assert.equal(toolProbeMatches(candidate.probe, { commands: ['cua'] }, 'cli'), true);
});

test('API providers and authorized runtime form an additional gate', () => {
  const candidate = distributedCandidate(
    distributedCatalog(),
    'computer-use',
    'anthropic-computer-use',
  );
  const evidence = {
    providers: ['anthropic'],
    apiTools: ['computer_toolset_20260801'],
  };
  assert.equal(
    toolProbeMatches(candidate.probe, { ...evidence, authorizedRuntime: false }, 'api'),
    false,
  );
  assert.equal(
    toolProbeMatches(candidate.probe, { ...evidence, authorizedRuntime: true }, 'api'),
    true,
  );
  assert.equal(
    toolProbeMatches(
      candidate.probe,
      { ...evidence, providers: ['openai'], authorizedRuntime: true },
      'api',
    ),
    false,
  );
});

test('library documentation checks locked local evidence before hosted recommendations', () => {
  const catalog = distributedCatalog();
  assert.equal(catalog.capabilities['library-docs']?.evidenceOrder?.[0], 'local-package-source');
  assert.deepEqual(
    distributedCandidate(catalog, 'library-docs', 'local-package-source').probe?.commands,
    ['git'],
  );
});

test('the distributed tool catalog satisfies its own contract', () => {
  const repository = join(import.meta.dirname, '..', '..', '..', '..');
  const catalog = parse(
    readFileSync(
      join(repository, 'template/skills/agent-harness/assets/data/tool-catalog.yaml'),
      'utf8',
    ),
  );
  assert.deepEqual(toolCatalogIssues(catalog), []);
});
