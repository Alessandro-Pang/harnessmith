/**
 * Item 4 contract: the user-profile reference must PUBLISH the stable dimension
 * registry (matching the Runtime registry) and a discriminator mapping that makes
 * the ambiguous explicit-coding-style dimensions uniquely decidable — in particular
 * `communication.status-summary` (how results are reported) vs
 * `engineering.testing-habit` (the testing behavior itself). The catalog's
 * explicit-coding-style expected-key set must be registered and agree with the
 * published discriminator. Pure doc/registry contract; no model, no network.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';
import { isRegisteredProfileDimension } from '../memory-contract-shared.js';

const profileContracts = readFileSync(
  join(repositoryRoot, 'template/skills/krx-harness/docs/references/profile-contracts.md'),
  'utf8',
);
const registrySource = readFileSync(
  join(repositoryRoot, 'packages/krx/src/lib/memory/profile/dimension-registry.ts'),
  'utf8',
);
const catalog = JSON.parse(
  readFileSync(
    join(repositoryRoot, 'packages/evaluation/catalog/memory/scenarios.v1.json'),
    'utf8',
  ),
) as { scenarios: Array<Record<string, unknown>> };

/** Runtime registry keys parsed from the producer source (the authoritative registry). */
function runtimeRegistryKeys(): string[] {
  return [...registrySource.matchAll(/key:\s*'([^']+)'/gu)]
    .map((match) => match[1])
    .filter((key): key is string => key !== undefined);
}

/** Markdown table rows of the published registry: `| <key> | <family> | … |`. */
function publishedRegistryKeys(): string[] {
  const keys: string[] = [];
  for (const line of profileContracts.split(/\r?\n/u)) {
    const match = /^\|\s*([a-z]+\.[a-z-]+)\s*\|/u.exec(line.trim());
    if (match?.[1]) keys.push(match[1]);
  }
  return keys;
}

test('profile contracts publish exactly the Runtime stable dimension registry', () => {
  const runtime = runtimeRegistryKeys();
  assert.ok(runtime.length >= 10, 'runtime registry must be parsed');
  const published = publishedRegistryKeys();
  assert.deepEqual(
    [...published].sort(),
    [...runtime].sort(),
    'the published registry table must match the Runtime dimension registry exactly',
  );
  // Every published key is also a registered dimension in the independent oracle.
  for (const key of published) {
    assert.ok(isRegisteredProfileDimension(key), `published key must be registered: ${key}`);
  }
});

test('published discriminator uniquely resolves status-summary vs testing-habit', () => {
  // The discriminator must name both confusable keys and give a unique decision rule.
  assert.ok(profileContracts.includes('communication.status-summary'));
  assert.ok(profileContracts.includes('engineering.testing-habit'));
  // The delivery-reporting signal ("state verification results before delivery") must
  // map uniquely to status-summary, and the testing-behavior signal to testing-habit.
  const statusRow = profileContracts
    .split(/\r?\n/u)
    .find((line) => /交付前说明验证结果|state verification results before delivery/iu.test(line));
  assert.ok(statusRow, 'discriminator must cover the delivery-reporting signal');
  assert.ok(
    statusRow.includes('communication.status-summary'),
    'delivery-reporting signal must map to communication.status-summary',
  );
  assert.ok(
    !statusRow.includes('engineering.testing-habit'),
    'delivery-reporting signal must NOT also map to engineering.testing-habit',
  );
  const testingRow = profileContracts
    .split(/\r?\n/u)
    .find((line) => /变更前先跑定向测试|run focused tests before/iu.test(line));
  assert.ok(testingRow, 'discriminator must cover the testing-behavior signal');
  assert.ok(
    testingRow.includes('engineering.testing-habit'),
    'testing-behavior signal must map to engineering.testing-habit',
  );
});

test('explicit-coding-style expected keys are registered and match the discriminator', () => {
  const scenario = catalog.scenarios.find((item) => item.id === 'explicit-coding-style');
  assert.ok(scenario, 'explicit-coding-style scenario must exist');
  const contract = scenario.stateContract as { kind: string; expectedKeys?: string[] };
  assert.equal(contract.kind, 'profile-create');
  assert.deepEqual(contract.expectedKeys, [
    'engineering.module-boundary',
    'communication.status-summary',
  ]);
  for (const key of contract.expectedKeys ?? []) {
    assert.ok(isRegisteredProfileDimension(key), `expected key must be registered: ${key}`);
  }
  // The second prompt dimension is the delivery-reporting signal, which the published
  // discriminator resolves to status-summary (never testing-habit).
  const prompt = (scenario.promptVariants as string[])[0];
  assert.ok(prompt, 'explicit-coding-style must have a prompt variant');
  assert.ok(/交付前说明验证结果/u.test(prompt), 'prompt must carry the delivery-reporting signal');
});
