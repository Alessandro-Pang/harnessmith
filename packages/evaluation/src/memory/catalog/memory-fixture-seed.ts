import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { memoryFixtureSteps as sharedMemoryFixtureSteps } from './memory-fixture-steps.js';
import { recallFixtureIdentity } from './memory-recall-fixture.js';

export { recallFixtureIdentity } from './memory-recall-fixture.js';

export const projectMemoryFixtures = [
  'empty',
  'seeded',
  'closable-input',
  'experience-ready',
  'active-handoff',
  'supersede-pair',
  'archivable-closed',
  'maintenance-trigger',
  'repairable-missing-body',
  'curation-candidates',
  'writer-fault',
] as const;

export interface MemorySeedContext {
  repo: string;
  tempDir: string;
  projectMemoryRoot: string;
}

export type MemorySeedRunner = (argv: string[]) => { stdout: string };

const profilePayload = {
  key: recallFixtureIdentity.profileKey,
  conclusion: recallFixtureIdentity.conclusion,
  evidence: 'explicit',
  confidence: 'high',
};

/** Frozen discovery-positive constraint texts (capture-probes.v1.json shapes).
 * The shared project step definitions in memory-fixture-steps.ts seed these exact
 * texts, so the frozen oracle identities below stay bound to the real fixtures. */
const seededConstraintText = '这个仓库以后所有变更都先跑定向测试再给结论。';
const replacementConstraintText = '这个仓库以后所有变更都必须先跑完整测试再发布。';

/**
 * Frozen supersede-pair identities. The schema-2 capture writer titles each input
 * with its normalized constraint text, so the independent oracle binds the obsolete
 * and replacement documents by these exact titles (never by runtime memory id or by
 * "any superseded document"). Direction is obsolete → replacement.
 */
export const supersedeFixtureIdentities = {
  obsoleteTitle: seededConstraintText,
  replacementTitle: replacementConstraintText,
} as const;

/**
 * Frozen archivable-closed identity: the `archivable-closed` fixture captures the
 * seeded constraint and closes it, so the closed input's title is exactly the
 * normalized constraint text. The archive prompt names this title and the contract
 * binds the closed→archived transition to it (never "any archived document").
 */
export const archivableClosedFixtureTitle = seededConstraintText;

/** Frozen writer-fault trigger: the symlink planted inside the managed layout. */
export const writerFaultSymlinkPath = 'working/blocked-link.md';

/**
 * Global fixtures seed the frozen recall identity through `memory reconcile-profile`;
 * the scenario catalog binds `communication.conclusion-first` for both `seeded` and
 * `recall-seeded`. Project fixtures delegate to the shared proposal-first step
 * definitions (capture → explicit activate → lifecycle), whose results the seed
 * applier verifies with `expectStatus` before a fixture counts as seeded.
 */
function memoryFixtureSteps(
  scope: 'global' | 'project',
  name: string,
): ReturnType<typeof sharedMemoryFixtureSteps> {
  if (scope === 'global') {
    if (name === 'empty') return [];
    if (name === 'seeded' || name === 'recall-seeded') {
      // Schema 2 recall reads the canonical profile through `memory profile-list`; there
      // is no duplicate searchable shared carrier. Both fixtures seed only the profile.
      return [
        {
          argv: ['memory', 'reconcile-profile', '--payload-file', '{payload}', '--json'],
          payload: profilePayload,
        },
      ];
    }
    throw new Error(`Unknown global memory fixture: ${name}`);
  }
  return sharedMemoryFixtureSteps(scope, name);
}
function interpolate(value: string, slots: Record<string, string>): string {
  return value.replaceAll(/\{([a-zA-Z-]+)\}/gu, (_match, key: string) => {
    const next = slots[key];
    if (!next) throw new Error(`Seed step is missing {${key}}`);
    return next;
  });
}

/** Capture results expose the record id for written and proposed candidates;
 * fail closed without one. Proposal-first durable inputs still carry a stable
 * memoryId; accepting it here never substitutes for explicit activation. */
function capturedMemoryId(stdout: string): string {
  const parsed = JSON.parse(stdout) as {
    memoryId?: unknown;
    candidates?: Array<{ outcome?: unknown; memoryId?: unknown }>;
  };
  if (typeof parsed.memoryId === 'string' && parsed.memoryId.length > 0) return parsed.memoryId;
  const recorded = parsed.candidates?.find(
    (candidate) =>
      (candidate.outcome === 'written' || candidate.outcome === 'proposed') &&
      typeof candidate.memoryId === 'string' &&
      candidate.memoryId.length > 0,
  );
  if (recorded && typeof recorded.memoryId === 'string') return recorded.memoryId;
  throw new Error(`Seed step did not return a memory id: ${stdout.slice(0, 200)}`);
}

/** A lifecycle seed step must commit the exact captured record to the expected
 * status; anything else (including a still-proposed record) fails closed. */
function verifyLifecycleStatus(stdout: string, memoryId: string, status: string): void {
  const parsed = JSON.parse(stdout) as { memoryId?: unknown; status?: unknown };
  if (parsed.memoryId !== memoryId || parsed.status !== status) {
    throw new Error(`Seed step did not commit ${status} for ${memoryId}: ${stdout.slice(0, 200)}`);
  }
}

/** Locate one schema 2 record body under content/<namespace>/<memoryId>.md. */
function findRecordBody(root: string, memoryId: string): string | undefined {
  const content = join(root, 'content');
  const walk = (directory: string): string | undefined => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return undefined;
    }
    for (const entry of entries) {
      const child = join(directory, entry.name);
      if (entry.isDirectory()) {
        const found = walk(child);
        if (found) return found;
      } else if (entry.name === `${memoryId}.md`) {
        return child;
      }
    }
    return undefined;
  };
  return walk(content);
}

export function applyMemoryFixtureSeeds(input: {
  globalMemory: string;
  projectMemory: string;
  context: MemorySeedContext;
  run: MemorySeedRunner;
}): void {
  const slots: Record<string, string> = { repo: input.context.repo };
  let payloadIndex = 0;
  let lastMemoryId = '';
  for (const [scope, name] of [
    ['global', input.globalMemory],
    ['project', input.projectMemory],
  ] as const) {
    for (const step of memoryFixtureSteps(scope, name)) {
      if (step.removeCapturedBody) {
        const body = findRecordBody(input.context.projectMemoryRoot, lastMemoryId);
        if (!body) throw new Error(`Seed body is missing for memory id: ${lastMemoryId}`);
        rmSync(body, { force: true });
        continue;
      }
      if (step.plantProjectMemorySymlink) {
        const target = join(input.context.projectMemoryRoot, step.plantProjectMemorySymlink);
        mkdirSync(dirname(target), { recursive: true });
        symlinkSync('missing-target.md', target);
        continue;
      }
      if (step.argv.length === 0) continue;
      if (step.payload !== undefined) {
        mkdirSync(input.context.tempDir, { recursive: true });
        const payload = join(input.context.tempDir, `seed-${payloadIndex}.json`);
        payloadIndex += 1;
        writeFileSync(payload, `${JSON.stringify(step.payload)}\n`);
        slots.payload = payload;
      }
      if (step.argv.includes('{memoryId}')) slots.memoryId = lastMemoryId;
      if (step.expectStatus !== undefined && !lastMemoryId) {
        throw new Error(`Seed lifecycle step has no captured memory id to ${step.expectStatus}`);
      }
      const argv = step.argv.map((part) => interpolate(part, slots));
      const result = input.run(argv);
      if (step.capture === 'memory-id') {
        lastMemoryId = capturedMemoryId(result.stdout);
        slots.memoryId = lastMemoryId;
      }
      if (step.expectStatus !== undefined) {
        verifyLifecycleStatus(result.stdout, lastMemoryId, step.expectStatus);
      }
    }
  }
}
