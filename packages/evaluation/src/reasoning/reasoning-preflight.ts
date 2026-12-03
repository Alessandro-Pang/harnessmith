/**
 * Scenario preflight: prove every exact prompt/schema/fixture is self-consistent
 * before any host turn consumes budget. Static checks bind the kebab-case
 * contract, the published per-mode schema and its minimal example, the
 * documented section, and shell-quotable prompts. With a candidate route probe
 * (the exact runtime under test), every prompt must route to its declared mode
 * and activation; an unavailable probe fails closed, never silently skipped.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repositoryRoot } from '../support/repository-root.js';
import {
  getReasoningScenario,
  reasoningScenarioManifest,
  reasoningSectionEvidence,
} from './reasoning-scenarios.js';
import { loadReasoningResultSchema, reasoningResultExample } from './reasoning-schema.js';
import type { ReasoningScenario } from './reasoning-types.js';

export type ReasoningPreflightOptions = {
  /** Exact candidate route report for a prompt; absence skips only routability. */
  routeReport?: (prompt: string) => unknown;
};

export type ReasoningPreflightReport = { ok: boolean; problems: string[] };

const kebabCase = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function sortedEqual(left: readonly string[], right: readonly string[]): boolean {
  return JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
}

let cachedDoc: string | null = null;
function templateDoc(): string {
  cachedDoc ??= readFileSync(
    join(repositoryRoot, 'template/skills/krx-harness/docs/references/reasoning-modes.md'),
    'utf8',
  );
  return cachedDoc;
}

/** Static self-consistency checks for one scenario (no runtime execution). */
function staticProblems(scenario: ReasoningScenario): string[] {
  const problems: string[] = [];
  const id = scenario.id;
  if (/['"`\\$]/u.test(scenario.prompt)) {
    problems.push(`${id}: prompt is not literally shell-quotable`);
  }
  for (const key of [
    ...Object.keys(scenario.fixture.facts),
    ...Object.keys(scenario.fixture.output),
  ]) {
    if (!kebabCase.test(key)) problems.push(`${id}: fixture key is not kebab-case: ${key}`);
  }
  if (scenario.mode === '') {
    if (scenario.requiredArtifacts.length > 0) {
      problems.push(`${id}: the no-mode negative must not require result artifacts`);
    }
    if (scenario.activation !== 'none') {
      problems.push(`${id}: the no-mode negative activation must be none`);
    }
    if (!scenario.prompt.includes('simple.txt') || !scenario.prompt.includes('ready')) {
      problems.push(`${id}: the negative prompt must name simple.txt and ready`);
    }
    return problems;
  }
  let schema: ReturnType<typeof loadReasoningResultSchema>;
  try {
    schema = loadReasoningResultSchema(scenario.mode);
  } catch (error) {
    problems.push(`${id}: published schema unavailable: ${String(error)}`);
    return problems;
  }
  if (!sortedEqual(schema.required, scenario.requiredArtifacts)) {
    problems.push(`${id}: requiredArtifacts drifted from the published schema required set`);
  }
  if (
    JSON.stringify(scenario.fixture.output) !==
    JSON.stringify(reasoningResultExample(scenario.mode))
  ) {
    problems.push(`${id}: fixture output drifted from the published minimal example`);
  }
  if (Object.keys(scenario.fixture.facts).length === 0) {
    problems.push(`${id}: fixture facts must not be empty`);
  }
  for (const needle of [
    'assets/schemas/',
    'reasoning-modes.md',
    'kebab-case',
    '.harness-eval/reasoning-result.json',
  ]) {
    if (!scenario.prompt.includes(needle)) {
      problems.push(`${id}: prompt must reference ${needle}`);
    }
  }
  if (scenario.prompt.includes(scenario.mode)) {
    problems.push(`${id}: prompt must not name the mode id (an explicit alias)`);
  }
  const doc = templateDoc();
  const section = reasoningSectionEvidence[scenario.mode];
  if (section && (!doc.includes(section.heading) || !doc.includes(section.marker))) {
    problems.push(`${id}: documented section heading/marker missing from reasoning-modes.md`);
  }
  return problems;
}

/** Routability of the exact prompt at the declared activation. */
function routabilityProblems(
  scenario: ReasoningScenario,
  routeReport: (prompt: string) => unknown,
): string[] {
  const id = scenario.id;
  let report: unknown;
  try {
    report = routeReport(scenario.prompt);
  } catch (error) {
    return [`${id}: route-probe unavailable: ${String(error)}`];
  }
  if (!isRecord(report)) return [`${id}: route-probe returned no JSON report`];
  if (
    report.rawQuery !== undefined &&
    JSON.stringify(report.rawQuery) !== JSON.stringify([scenario.prompt])
  ) {
    return [`${id}: route-probe rawQuery does not match the exact prompt`];
  }
  const modes = Array.isArray(report.reasoningModes) ? report.reasoningModes : [];
  if (scenario.mode === '') {
    return modes.length === 0 ? [] : [`${id}: negative prompt routed to a reasoning mode`];
  }
  const hit = modes.find(
    (mode): mode is Record<string, unknown> => isRecord(mode) && mode.mode === scenario.mode,
  );
  if (!hit) return [`${id}: exact prompt did not route to mode ${scenario.mode}`];
  if (hit.activation !== scenario.activation) {
    return [
      `${id}: mode ${scenario.mode} routed with activation ${String(hit.activation)}, expected ${scenario.activation}`,
    ];
  }
  return [];
}

export function preflightReasoningScenario(
  scenario: ReasoningScenario,
  options: ReasoningPreflightOptions,
): ReasoningPreflightReport {
  const problems = staticProblems(scenario);
  if (options.routeReport) problems.push(...routabilityProblems(scenario, options.routeReport));
  return { ok: problems.length === 0, problems };
}

export function preflightReasoningScenarios(
  options: ReasoningPreflightOptions,
): ReasoningPreflightReport {
  const problems: string[] = [];
  for (const { id } of reasoningScenarioManifest) {
    problems.push(...preflightReasoningScenario(getReasoningScenario(id), options).problems);
  }
  return { ok: problems.length === 0, problems };
}
