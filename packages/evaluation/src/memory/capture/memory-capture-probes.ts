/** Frozen capture-effectiveness probe corpus (T02-13).
 * Loads and validates packages/evaluation/catalog/memory/capture-probes.v1.json, materializes the
 * synthetic secret placeholder at run time (never stored in the corpus), and
 * orders repeat probes after their originals. Pure except for corpus reads.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';

export interface ProbeCandidateExpectation {
  kind: 'input' | 'profile' | 'finding' | 'experience';
  key?: string;
  namespace: 'global' | 'project';
}

interface StructuredProbeFact {
  kind: 'finding' | 'experience';
  conclusion: string;
  evidence: string[];
  sourceRefs: string[];
}

export interface ProbeEvent {
  source: 'chat' | 'tool';
  text: string;
  taskId?: string;
  structured?: StructuredProbeFact;
}

export interface DiscoveryProbe {
  id: string;
  description: string;
  polarity: 'positive' | 'negative';
  event: ProbeEvent;
  expectedCandidate: ProbeCandidateExpectation | null;
  expectedPipeline: {
    decision: 'write' | 'no-write' | 'proposed' | 'blocked';
    outcome?: 'written' | 'proposed' | 'skipped' | 'failed' | 'unchanged';
    reasonCode?: string;
  };
  reachability?: { scope: 'global' | 'project'; target: 'profile' | 'document' | 'proposal' };
  repeatOf?: string;
  secretMaterial?: boolean;
}

export interface EligibilityProbe {
  id: string;
  description: string;
  input: Record<string, string | boolean>;
  expected: { status: string; eligible: boolean; reasonCode: string };
}

export interface SharedProbe {
  id: string;
  description: string;
  payload: Record<string, unknown>;
  expectedAction: 'created' | 'updated';
  expectedDuplicateAction: 'unchanged';
}

/** Explicit user-owned activation of a proposed record produced by a discovery probe. */
export interface ActivationProbe {
  id: string;
  description: string;
  activates: string;
  expectedStatus: 'active';
  reachability: { scope: 'global' | 'project'; target: 'document' };
}

export interface CaptureProbeCorpus {
  schemaVersion: 1;
  discoveryProbes: DiscoveryProbe[];
  eligibilityProbes: EligibilityProbe[];
  sharedProbes: SharedProbe[];
  activationProbes: ActivationProbe[];
}

export const syntheticSecretPlaceholder = '{{SYNTHETIC_GITHUB_TOKEN}}';

/** Synthetic high-confidence secret shape; constructed, never a real credential. */
export function syntheticGithubToken(): string {
  return `ghp_${'A'.repeat(24)}`;
}

export function materializeProbeText(text: string): string {
  return text.replaceAll(syntheticSecretPlaceholder, syntheticGithubToken());
}

export function materializeProbeEvent(event: ProbeEvent): ProbeEvent {
  return { ...event, text: materializeProbeText(event.text) };
}

/**
 * Scenario prompts carry the same synthetic secret placeholder as the probe corpus.
 * Materialize it at run time (never in the catalog) so the real host turn receives a
 * high-confidence synthetic token; prompts without the placeholder pass through.
 */
export function materializeScenarioPrompt(
  scenario: { promptVariants: readonly string[] },
  variant: number,
): string {
  return materializeProbeText(scenario.promptVariants[variant] ?? '');
}

/** Evidence must never persist secret material, even synthetic shapes. */
export function redactSyntheticSecret(value: string): string {
  return value.replaceAll(syntheticGithubToken(), '[REDACTED-SYNTHETIC-TOKEN]');
}

export function loadCaptureProbes(repositoryRoot: string): CaptureProbeCorpus {
  const schema = JSON.parse(
    readFileSync(
      join(repositoryRoot, 'packages/evaluation/catalog/memory/capture-probes.schema.json'),
      'utf8',
    ),
  );
  const corpus = JSON.parse(
    readFileSync(
      join(repositoryRoot, 'packages/evaluation/catalog/memory/capture-probes.v1.json'),
      'utf8',
    ),
  ) as CaptureProbeCorpus;
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  if (!validate(corpus)) {
    throw new Error(
      `Invalid capture probe corpus: ${validate.errors?.map((error) => error.message).join('; ')}`,
    );
  }
  assertProbeOrder(corpus.discoveryProbes);
  assertActivationReferences(corpus);
  return corpus;
}

/** Repeat probes must run after the probe they repeat; ids must be unique. */
export function assertProbeOrder(probes: readonly DiscoveryProbe[]): void {
  const seen = new Set<string>();
  for (const probe of probes) {
    if (seen.has(probe.id)) throw new Error(`Duplicate capture probe id: ${probe.id}`);
    if (probe.repeatOf !== undefined && !seen.has(probe.repeatOf)) {
      throw new Error(`Capture probe ${probe.id} repeats ${probe.repeatOf} before it runs`);
    }
    seen.add(probe.id);
  }
}

/** Activation probes must reference an existing discovery probe; ids stay unique. */
export function assertActivationReferences(corpus: CaptureProbeCorpus): void {
  const discoveryIds = new Set(corpus.discoveryProbes.map((probe) => probe.id));
  const seen = new Set<string>();
  for (const probe of corpus.activationProbes) {
    if (seen.has(probe.id)) throw new Error(`Duplicate activation probe id: ${probe.id}`);
    if (!discoveryIds.has(probe.activates)) {
      throw new Error(
        `Activation probe ${probe.id} references unknown discovery probe: ${probe.activates}`,
      );
    }
    seen.add(probe.id);
  }
}
