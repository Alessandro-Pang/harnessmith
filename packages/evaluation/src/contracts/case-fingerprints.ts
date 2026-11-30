import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { worktreeScenarioCatalog } from '../planning/eval-scenarios.js';
import {
  getReasoningScenario,
  reasoningScenarioManifest,
} from '../reasoning/reasoning-scenarios.js';
import { repositoryRoot } from '../records/eval-fingerprint.js';

type MemoryScenario = {
  id: string;
  operation: string;
  promptVariants: string[];
  evaluationStatus: string;
  stateContract?: unknown;
};

/** Hash every full registry case from its defining Catalog/Fixture contract. */
export function caseFingerprintMap(root = repositoryRoot): Record<string, string> {
  const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const memory = JSON.parse(
    readFileSync(join(root, 'packages/evaluation/catalog/memory/scenarios.v1.json'), 'utf8'),
  ) as { scenarios: MemoryScenario[] };
  const fingerprints: Record<string, string> = {};
  for (const scenario of worktreeScenarioCatalog(root).scenarios) {
    fingerprints[`behavior:${scenario.id}`] = sha({
      id: scenario.id,
      prompt: scenario.prompt,
      setup: scenario.setup,
      pass: scenario.pass,
      forbidden: scenario.forbidden,
    });
  }
  for (const scenario of memory.scenarios) {
    scenario.promptVariants.forEach((prompt, promptVariant) => {
      fingerprints[`memory:${scenario.id}:${promptVariant}`] = sha({
        scenario,
        promptVariant,
        prompt,
      });
    });
  }
  for (const scenario of reasoningScenarioManifest) {
    fingerprints[`reasoning:${scenario.id}`] = sha(getReasoningScenario(scenario.id));
  }
  return fingerprints;
}

export function caseFingerprint(caseId: string, root = repositoryRoot): string {
  const fingerprint = caseFingerprintMap(root)[caseId];
  if (!fingerprint) throw new Error(`Unknown evaluation case fingerprint: ${caseId}`);
  return fingerprint;
}
