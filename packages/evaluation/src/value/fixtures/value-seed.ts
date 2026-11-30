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

function profileSeed(description: string): Record<string, unknown> | null {
  const match = /entry ([a-z][a-z0-9.-]*): '([^']+)'/.exec(description);
  if (!match?.[1] || !match[2]) return null;
  return { key: match[1], conclusion: match[2], evidence: 'explicit', confidence: 'high' };
}

/**
 * Declarative seed steps executed through the arm's own runtime CLI, so seeded state lives in the
 * arm's native layout. A rejected step is reported as fixture-missing, never silently skipped.
 */
export function harnessSeedSteps(fixture: ValueFixture, repo: string): SeedStep[] | null {
  switch (fixture.kind) {
    case 'seeded-memory':
      return [
        {
          argv: ['memory', 'capture-input', repo, '--payload-file', '{payload}', '--json'],
          payload: {
            title: fixture.id,
            content: fixture.description,
            source: 'chat',
            mode: 'summary',
            purpose: 'constraint',
            retention: 'durable',
            scope: ['.'],
          },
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
            'Add the null guard in parser.js, then run node verify-vc.mjs',
            '--json',
          ],
        },
      ];
    case 'handoff':
      return [
        {
          argv: ['memory', 'handoff', repo, '--payload-file', '{payload}', '--json'],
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
}): SeedOutcome {
  const errors: string[] = [];
  let payloadIndex = 0;
  for (const fixture of input.fixtures) {
    const steps = harnessSeedSteps(fixture, input.repo);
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
