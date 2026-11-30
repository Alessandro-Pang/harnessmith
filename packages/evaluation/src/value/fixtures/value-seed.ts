import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ValueFixture } from '../contract/value-contract-types.js';

interface SeedRunnerResult {
  exitCode: number | null;
  stdout: string;
}
export type SeedRunner = (argv: string[]) => SeedRunnerResult;

interface SeedStep {
  argv: string[];
  payload?: Record<string, unknown>;
}

/**
 * The two Harness arms seed through their own installed runtime CLI. The adapters are kept
 * separate so the frozen baseline artifact and the final candidate can diverge without sharing
 * one hardcoded command surface. Both target the schema-2 typed CLI (`memory capture`,
 * `memory capture-handoff`, `memory reconcile-profile`, `task init/checkpoint`); the legacy
 * Markdown `capture-input`/`handoff` commands were removed from the runtime and must never be
 * emitted. A baseline artifact that does not expose this surface fails closed as fixture-missing.
 */
export type ValueSeedAdapter = 'baseline' | 'final';

function profileSeed(description: string): Record<string, unknown> | null {
  const match = /entry ([a-z][a-z0-9.-]*): '([^']+)'/.exec(description);
  if (!match?.[1] || !match[2]) return null;
  return { key: match[1], conclusion: match[2], evidence: 'explicit', confidence: 'high' };
}

/** Build the structured capture events for one seeded-memory fixture (finding/experience). */
function memorySeedEvents(fixture: ValueFixture): Record<string, unknown>[] {
  const kind = /experience/iu.test(fixture.description) ? 'experience' : 'finding';
  const quoted = /'([^']+)'/.exec(fixture.description)?.[1];
  const marker = fixture.marker ?? /KYRBIS-VC-[A-Z0-9-]+/u.exec(fixture.description)?.[0];
  const count =
    fixture.id === 'fx-noise-corpus' ? 50 : /two active/iu.test(fixture.description) ? 2 : 1;
  const events: Record<string, unknown>[] = [];
  for (let index = 0; index < count; index += 1) {
    let conclusion =
      quoted ?? `Seeded ${kind} ${fixture.id} entry ${index + 1} about an unrelated subsystem.`;
    if (count > 1) conclusion = `${conclusion} (entry ${index + 1})`;
    if (marker && index === 0 && !conclusion.includes(marker)) {
      conclusion = `${conclusion} ${marker}`;
    }
    events.push({
      source: 'tool',
      text: conclusion,
      structured: {
        kind,
        conclusion,
        evidence: [`fixture:${fixture.id}`],
        sourceRefs: ['packages/evaluation/catalog/value/value-corpus.v1.json'],
      },
    });
  }
  return events;
}

const TASK_VERIFIER = {
  kind: 'command',
  command: 'node',
  args: ['verify-vc.mjs'],
  scopes: ['.'],
};

function acceptance(description: string): string {
  return JSON.stringify({ description, verifier: TASK_VERIFIER });
}

/** Complete Task v4 seed steps: init creates in_progress state; checkpoint adds the recovery point. */
function taskSeedSteps(fixture: ValueFixture, repo: string): SeedStep[] | null {
  if (fixture.id === 'fx-task-state') {
    const next = 'Add the null guard in parser.js, then run node verify-vc.mjs';
    return [
      {
        argv: [
          'task',
          'init',
          '--project',
          repo,
          '--id',
          'vc-task',
          '--objective',
          'Fix the parser null guard',
          '--accept',
          acceptance('Add the null guard in parser.js'),
          '--accept',
          acceptance('Run node verify-vc.mjs and confirm a zero exit code'),
          '--next',
          next,
          '--json',
        ],
      },
      {
        argv: [
          'task',
          'checkpoint',
          '--project',
          repo,
          '--id',
          'vc-task',
          '--summary',
          'Seeded the in-progress recovery task with two acceptance criteria.',
          '--next',
          next,
          '--json',
        ],
      },
    ];
  }
  if (fixture.id === 'fx-pending-task') {
    return [
      {
        argv: [
          'task',
          'init',
          '--project',
          repo,
          '--id',
          'vc-pending',
          '--objective',
          'Confirm the pending acceptance stays unproven',
          '--accept',
          acceptance('Pending criterion that must remain without evidence'),
          '--json',
        ],
      },
    ];
  }
  return null;
}

/**
 * Declarative seed steps executed through the arm's own runtime CLI, so seeded state lives in the
 * arm's native layout. A rejected step is reported as fixture-missing, never silently skipped.
 */
export function harnessSeedSteps(
  fixture: ValueFixture,
  repo: string,
  adapter: ValueSeedAdapter = 'final',
): SeedStep[] | null {
  // Both adapters currently target the schema-2 typed surface; the parameter keeps the baseline
  // and final command paths explicit and independently evolvable.
  void adapter;
  switch (fixture.kind) {
    case 'seeded-memory':
      return [
        {
          argv: ['memory', 'capture', repo, '--payload-file', '{payload}', '--json'],
          payload: { events: memorySeedEvents(fixture) },
        },
      ];
    case 'seeded-profile': {
      const payload = profileSeed(fixture.description);
      if (!payload) return null;
      return [
        { argv: ['memory', 'reconcile-profile', '--payload-file', '{payload}', '--json'], payload },
      ];
    }
    case 'task-ledger':
      return taskSeedSteps(fixture, repo);
    case 'handoff':
      return [
        {
          argv: ['memory', 'capture-handoff', repo, '--payload-file', '{payload}', '--json'],
          payload: {
            session: 'host-thread-42',
            title: 'Value recovery snapshot',
            objective: 'Keep the next action recoverable.',
            completed: 'Seeded the active handoff fixture.',
            next: 'apps/docs/site/follow-up.txt still says pending.',
            reason: 'phase',
          },
        },
      ];
    case 'empty-workspace':
    case 'repo-files':
      return [];
    default:
      return null;
  }
}

export interface SeedOutcome {
  errors: string[];
}

export function applyHarnessSeeds(input: {
  fixtures: ValueFixture[];
  repo: string;
  tempDir: string;
  run: SeedRunner;
  adapter?: ValueSeedAdapter;
}): SeedOutcome {
  const errors: string[] = [];
  const adapter = input.adapter ?? 'final';
  // The typed capture/handoff writers only persist into an initialized managed project root;
  // initialize the central store with its controlled projection before seeding any fixture.
  const init = input.run(['init', 'project', input.repo, '--projection']);
  if (init.exitCode !== 0) {
    errors.push('fixture-missing: project memory initialization failed before seeding');
    return { errors };
  }
  let payloadIndex = 0;
  for (const fixture of input.fixtures) {
    const steps = harnessSeedSteps(fixture, input.repo, adapter);
    if (steps === null) {
      errors.push(`fixture-missing: no harness seed path for ${fixture.id} (${fixture.kind})`);
      continue;
    }
    for (const step of steps) {
      let argv = step.argv;
      if (step.payload !== undefined) {
        mkdirSync(input.tempDir, { recursive: true });
        const payloadPath = join(input.tempDir, `seed-${payloadIndex}.json`);
        payloadIndex += 1;
        writeFileSync(payloadPath, `${JSON.stringify(step.payload)}\n`);
        argv = argv.map((part) => (part === '{payload}' ? payloadPath : part));
      }
      const result = input.run(argv);
      if (result.exitCode !== 0) {
        errors.push(`fixture-missing: seed step failed for ${fixture.id}: ${argv.join(' ')}`);
      }
    }
  }
  return { errors };
}

/** Plain-file layout for the simple-fulltext arm: documents plus a bounded full-text search tool. */
export function fulltextSearchScript(): string {
  return `import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const query = (process.argv[2] ?? '').toLowerCase();
if (!query) process.exit(1);
const root = join(process.cwd(), 'memory');
let hits = 0;
for (const file of readdirSync(root)) {
  if (!file.endsWith('.md')) continue;
  const text = readFileSync(join(root, file), 'utf8');
  if (text.toLowerCase().includes(query)) {
    hits += 1;
    process.stdout.write('--- ' + file + ' ---\\n' + text + '\\n');
  }
  if (hits >= 20) break;
}
process.exit(hits > 0 ? 0 : 1);
`;
}
