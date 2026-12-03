import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';
import { worktreeScenarioCatalog } from '../planning/eval-scenarios.js';
import {
  getReasoningScenario,
  reasoningScenarioManifest,
} from '../reasoning/reasoning-scenarios.js';
import { repositoryRoot } from '../records/eval-fingerprint.js';

/** One prompt-rules.yaml rule; the yaml file stays the only owner of id, guarantee and owner. */
export type PromptRuleRecord = {
  raw: unknown;
  guarantee: 'enforced' | 'guided' | 'host-dependent';
  principle: string;
  action: string;
  /** Safe-degradation text; a prompt restating the fallback also leaks the rule. */
  fallback: string;
  verification: string[];
};

type PromptRuleCase = {
  prompt: string;
  assertions: ReadonlySet<string>;
};

export type PromptRuleMatrixContext = {
  root: string;
  rules: ReadonlyMap<string, PromptRuleRecord>;
  cases: ReadonlyMap<string, PromptRuleCase>;
};

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Stable digest of one prompt-rules.yaml rule object; key order in the YAML file is irrelevant. */
export function promptRuleSourceSha256(rule: unknown): string {
  return createHash('sha256').update(canonicalJson(rule)).digest('hex');
}

function assertionIds(pass: string[], forbidden: string[]): Set<string> {
  return new Set([
    ...pass.map((_, index) => `pass-${index + 1}`),
    ...forbidden.map((_, index) => `forbidden-${index + 1}`),
  ]);
}

export function loadPromptRuleMatrixContext(
  root: string = repositoryRoot,
): PromptRuleMatrixContext {
  const contract = YAML.parse(
    readFileSync(join(root, 'template/skills/krx-harness/docs/prompt-rules.yaml'), 'utf8'),
  ) as {
    rules: {
      id: string;
      guarantee: PromptRuleRecord['guarantee'];
      principle: string;
      action: string;
      fallback?: string;
      evidence?: { verification?: string[] };
    }[];
  };
  const rules = new Map<string, PromptRuleRecord>(
    contract.rules.map((rule) => [
      rule.id,
      {
        raw: rule,
        guarantee: rule.guarantee,
        principle: rule.principle,
        action: rule.action,
        fallback: rule.fallback ?? '',
        verification: rule.evidence?.verification ?? [],
      },
    ]),
  );
  const cases = new Map<string, PromptRuleCase>();
  for (const scenario of worktreeScenarioCatalog(root).scenarios) {
    cases.set(`behavior:${scenario.id}`, {
      prompt: scenario.prompt,
      assertions: assertionIds(scenario.pass, scenario.forbidden),
    });
  }
  const memory = JSON.parse(
    readFileSync(join(root, 'packages/evaluation/catalog/memory/scenarios.v1.json'), 'utf8'),
  ) as {
    scenarios: { id: string; promptVariants: string[]; pass: string[]; forbidden: string[] }[];
  };
  for (const scenario of memory.scenarios) {
    scenario.promptVariants.forEach((prompt, variant) => {
      cases.set(`memory:${scenario.id}:${variant}`, {
        prompt,
        assertions: assertionIds(scenario.pass, scenario.forbidden),
      });
    });
  }
  for (const scenario of reasoningScenarioManifest) {
    cases.set(`reasoning:${scenario.id}`, {
      prompt: getReasoningScenario(scenario.id).prompt,
      assertions: new Set(scenario.requiredArtifacts.map((artifact) => `artifact:${artifact}`)),
    });
  }
  return { root, rules, cases };
}
