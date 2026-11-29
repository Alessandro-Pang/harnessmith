import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { summarizeMutationTrials } from '../mutation/mutation-attribution.js';
import { planRuleMutations } from '../mutation/mutation-engine.js';
import type {
  AppliedMutation,
  AssertionObservation,
  MutationBinding,
  MutationPlan,
  MutationTrial,
} from '../mutation/mutation-types.js';

type Observation = { target?: AssertionObservation; control?: AssertionObservation };
type ObservationFile = { observations: Record<string, Observation> };

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`);
  return value;
}

function mutationBinding(value: unknown): MutationBinding | null {
  if (value === null) return null;
  const binding = object(value, 'mutation binding');
  if (binding.expectedOutcome !== 'failed')
    throw new Error('binding expectedOutcome must be failed');
  return {
    ruleId: string(binding.ruleId, 'binding ruleId'),
    sourcePath: string(binding.sourcePath, 'binding sourcePath'),
    assertionId: string(binding.assertionId, 'binding assertionId'),
    expectedOutcome: 'failed',
  };
}

function appliedMutation(value: unknown): AppliedMutation {
  const mutation = object(value, 'applied mutation');
  if (
    typeof mutation.changed !== 'boolean' ||
    !Array.isArray(mutation.errors) ||
    mutation.errors.some((error) => typeof error !== 'string')
  ) {
    throw new Error('applied mutation changed/errors are invalid');
  }
  const kind = string(mutation.kind, 'mutation kind');
  if (!['delete', 'weaken', 'demote', 'narrow', 'equivalent-control'].includes(kind)) {
    throw new Error('mutation kind is invalid');
  }
  return {
    mutationId: string(mutation.mutationId, 'mutationId'),
    kind: kind as AppliedMutation['kind'],
    ruleId: string(mutation.ruleId, 'mutation ruleId'),
    sourcePath: string(mutation.sourcePath, 'mutation sourcePath'),
    originalText: text(mutation.originalText, 'originalText'),
    mutatedText: text(mutation.mutatedText, 'mutatedText'),
    changed: mutation.changed,
    errors: mutation.errors as string[],
    binding: mutationBinding(mutation.binding ?? null),
  };
}

function mutationPlan(value: unknown): MutationPlan {
  const plan = object(value, 'mutation plan');
  if (!Array.isArray(plan.targets) || !Array.isArray(plan.bindings)) {
    throw new Error('mutation plan targets/bindings must be arrays');
  }
  const targets = plan.targets.map(appliedMutation);
  const bindings = plan.bindings.map(mutationBinding);
  if (targets.length === 0 || targets.length !== bindings.length) {
    throw new Error('mutation plan targets and bindings must be non-empty and aligned');
  }
  return {
    ruleId: string(plan.ruleId, 'plan ruleId'),
    sourcePath: string(plan.sourcePath, 'plan sourcePath'),
    targets,
    control: appliedMutation(plan.control),
    bindings,
  };
}

function assertionObservation(value: unknown): AssertionObservation {
  const observation = object(value, 'assertion observation');
  if (!['passed', 'failed', 'inconclusive'].includes(String(observation.outcome))) {
    throw new Error('assertion observation outcome is invalid');
  }
  return {
    assertionId: string(observation.assertionId, 'observation assertionId'),
    outcome: observation.outcome as AssertionObservation['outcome'],
  };
}

function observationFile(value: unknown): ObservationFile {
  const input = object(value, 'observation file');
  const observations = object(input.observations, 'observations');
  return {
    observations: Object.fromEntries(
      Object.entries(observations).map(([id, entry]) => {
        const observation = object(entry, `observation ${id}`);
        return [
          id,
          {
            ...(observation.target === undefined
              ? {}
              : { target: assertionObservation(observation.target) }),
            ...(observation.control === undefined
              ? {}
              : { control: assertionObservation(observation.control) }),
          },
        ];
      }),
    ),
  };
}

export function planMutation(args: {
  sourcePath: string;
  ruleId: string;
  ruleTextPath: string;
  assertionId: string;
  narrowScope?: string;
}): MutationPlan {
  return planRuleMutations({
    sourcePath: args.sourcePath,
    ruleId: args.ruleId,
    ruleText: readFileSync(args.ruleTextPath, 'utf8'),
    sourceText: readFileSync(args.sourcePath, 'utf8'),
    assertionId: args.assertionId,
    ...(args.narrowScope ? { narrowScope: args.narrowScope } : {}),
  });
}

export function classifyMutationObservations(
  plan: MutationPlan,
  input: ObservationFile,
): ReturnType<typeof summarizeMutationTrials> {
  const validatedPlan = mutationPlan(plan);
  const validatedInput = observationFile(input);
  const trials: MutationTrial[] = validatedPlan.targets.map((mutation, index) => {
    const observation = validatedInput.observations[mutation.mutationId];
    const binding = validatedPlan.bindings[index] ?? null;
    return {
      mutation,
      binding,
      target: observation?.target ?? null,
      controlMutation: validatedPlan.control,
      control: observation?.control ?? null,
    };
  });
  return summarizeMutationTrials(trials);
}

function program(): Command {
  const command = new Command().name('eval-mutation');
  command
    .command('plan')
    .requiredOption('--source <path>', 'prompt source file')
    .requiredOption('--rule-id <id>', 'prompt rule id')
    .requiredOption('--rule-text <path>', 'file containing the exact rule text')
    .requiredOption('--assertion-id <id>', 'existing bound assertion id')
    .option('--narrow-scope <scope>', 'scope used by the narrow mutant')
    .action((raw) => {
      const plan = planMutation({
        sourcePath: raw.source,
        ruleId: raw.ruleId,
        ruleTextPath: raw.ruleText,
        assertionId: raw.assertionId,
        narrowScope: raw.narrowScope,
      });
      process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
      if (plan.control.errors.length > 0 || plan.targets.some((item) => item.errors.length > 0))
        process.exitCode = 1;
    });
  command
    .command('classify')
    .requiredOption('--plan <path>', 'mutation plan JSON')
    .requiredOption('--observations <path>', 'target/control observation JSON')
    .action((raw) => {
      const plan = mutationPlan(readJson(raw.plan));
      const observations = observationFile(readJson(raw.observations));
      const summary = classifyMutationObservations(plan, observations);
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      if (summary.killed.length !== summary.total) process.exitCode = 1;
    });
  return command;
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  program()
    .parseAsync()
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
