/**
 * Isolated real-Runtime fixture for deterministic Memory end-to-end evaluation.
 *
 * Drives the current working-tree CLI in process (`createSourceCliExecutor`:
 * real commander registration + command handlers + `createRuntime(env)`), never
 * a model call and never a rebuilt bundle. Every durable assertion is recomputed
 * from the independent read-only schema-2 oracle (`memory-db-reader`) or direct
 * filesystem observation, never from CLI self-report alone. No git writes happen
 * outside the disposable fixture repository; no network is used.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { createSourceCliExecutor } from '../../capture/memory-capture-executor.js';
import { type MemoryStoreProjection, readMemoryStore } from '../../state/memory-db-reader.js';
import { createMemoryStateReader } from '../../state/memory-state.js';

export interface CliRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface RuntimeFixture {
  home: string;
  repo: string;
  stateRoot: string;
  memoryHome: string;
  env: NodeJS.ProcessEnv;
  run: (argv: string[]) => CliRun;
  checked: (argv: string[]) => CliRun;
  json: (argv: string[]) => Record<string, unknown>;
  payload: (name: string, value: unknown) => string;
  /** Real central-store root behind the checkout `.agent-docs` projection. */
  projectRoot: () => string;
  store: () => MemoryStoreProjection;
  globalStore: () => MemoryStoreProjection;
  reader: ReturnType<typeof createMemoryStateReader>;
}

const executor = createSourceCliExecutor();

function temporaryBase(): string {
  const preferred = '/Volumes/WorkDrive/dev-env/.tmp';
  try {
    if (statSync(preferred).isDirectory()) return preferred;
  } catch {
    // fall through to the system temporary directory
  }
  return tmpdir();
}

export function createRuntimeFixture(): RuntimeFixture {
  const home = mkdtempSync(join(temporaryBase(), 'kyrbis-memory-e2e-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, 'repo');
  const tempDir = join(home, 'tmp');
  mkdirSync(repo);
  mkdirSync(tempDir);
  // Disposable fixture identity only; never the evaluation worktree itself.
  const git = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  const userDataHome = join(home, '.kyrbis');
  const stateRoot = join(userDataHome, 'state');
  const memoryHome = join(userDataHome, 'memory');
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    HARNESS_HOME: userDataHome,
    HARNESS_STATE_HOME: stateRoot,
    HARNESS_MEMORY_HOME: memoryHome,
    HARNESS_PROJECT_MEMORY_STORE: join(userDataHome, 'project-memory'),
    HARNESS_PERSONAL_HOME: join(userDataHome, 'rules'),
    HARNESS_REPOSITORY_ROOT: repo,
    HARNESS_OWNER: 'eval-fixture',
    TMPDIR: tempDir,
    TZ: 'UTC',
    PATH: process.env.PATH ?? '',
  };
  const run = (argv: string[]): CliRun => executor.run(argv, env);
  const checked = (argv: string[]): CliRun => {
    const result = run(argv);
    assert.equal(result.exitCode, 0, `${argv.join(' ')}\n${result.stdout}\n${result.stderr}`);
    return result;
  };
  const json = (argv: string[]): Record<string, unknown> => {
    const result = checked(argv);
    const value: unknown = JSON.parse(result.stdout);
    assert.ok(value && typeof value === 'object', `expected JSON object: ${argv.join(' ')}`);
    return value as Record<string, unknown>;
  };
  let payloadIndex = 0;
  const payload = (name: string, value: unknown): string => {
    const path = join(tempDir, `${name}-${payloadIndex++}.json`);
    writeFileSync(path, `${JSON.stringify(value)}\n`);
    return path;
  };
  checked(['init', 'global']);
  checked(['init', 'project', repo, '--projection']);
  const projectRoot = (): string => realpathSync(join(repo, '.agent-docs'));
  return {
    home,
    repo,
    stateRoot,
    memoryHome,
    env,
    run,
    checked,
    json,
    payload,
    projectRoot,
    store: () => readMemoryStore(projectRoot()),
    globalStore: () => readMemoryStore(memoryHome),
    reader: createMemoryStateReader({ repo, memory: memoryHome }),
  };
}

export interface CaptureChatRun {
  /** The real runCli exit code; failed candidates (secret/...) exit non-zero. */
  run: CliRun;
  result: Record<string, unknown>;
}

/**
 * Drive the fixed capture pipeline with one chat event through the same runCli
 * contract, keeping the real exit code instead of masking it behind `checked`.
 */
export function captureChatEventRun(
  fixture: RuntimeFixture,
  text: string,
  name = 'capture',
): CaptureChatRun {
  const path = fixture.payload(name, { events: [{ source: 'chat', text }] });
  const run = fixture.run(['memory', 'capture', fixture.repo, '--payload-file', path, '--json']);
  const result: unknown = JSON.parse(run.stdout);
  assert.ok(result && typeof result === 'object', `expected JSON object: ${run.stdout}`);
  return { run, result: result as Record<string, unknown> };
}

/** Drive the fixed capture pipeline with one chat event and return its JSON result. */
export function captureChatEvent(
  fixture: RuntimeFixture,
  text: string,
  name = 'capture',
): Record<string, unknown> {
  const { run, result } = captureChatEventRun(fixture, text, name);
  assert.equal(run.exitCode, 0, `${run.stdout}\n${run.stderr}`);
  return result;
}

export interface PipelineCandidate {
  kind: string;
  key?: string;
  outcome: string;
  reasonCode: string;
  memoryId?: string;
}

export function pipelineCandidates(result: Record<string, unknown>): PipelineCandidate[] {
  assert.ok(Array.isArray(result.candidates), 'capture result must expose candidates');
  return result.candidates as PipelineCandidate[];
}

/**
 * Durable automatic capture is proposal-first: the typed writer lands a sourced
 * `proposed` record, never an active one. The candidate must carry its stable
 * memoryId so downstream steps can bind the exact durable row.
 */
export function proposedCandidate(
  result: Record<string, unknown>,
): PipelineCandidate & { memoryId: string } {
  const proposed = pipelineCandidates(result).find((candidate) => candidate.outcome === 'proposed');
  assert.ok(
    proposed?.memoryId,
    `expected a proposed candidate with memoryId: ${JSON.stringify(result)}`,
  );
  return proposed as PipelineCandidate & { memoryId: string };
}

/**
 * Explicit user-owned activation through the real `memory activate` CLI — the
 * only proposed → active path. The lifecycle self-report is cross-checked
 * against the independent read-only store oracle, never trusted alone.
 */
export function activateCaptured(
  fixture: RuntimeFixture,
  memoryId: string,
): Record<string, unknown> {
  const result = fixture.json(['memory', 'activate', fixture.repo, memoryId, '--json']);
  assert.equal(result.memoryId, memoryId, 'activation must bind the exact captured record');
  assert.equal(result.status, 'active', `activation must commit active: ${JSON.stringify(result)}`);
  const row = fixture.store().documents.find((document) => document.memory_id === memoryId);
  assert.ok(row, `activated record ${memoryId} must exist in memory_documents`);
  assert.equal(row.status, 'active', 'the durable row must really be active after activation');
  return result;
}

/**
 * Seed one durable chat input and explicitly activate it: capture lands the
 * sourced proposal, the real `memory activate` CLI commits `active`, and both
 * stages are verified against the independent oracle. Returns the captured
 * candidate identity for downstream durable assertions.
 */
export function captureActiveInput(
  fixture: RuntimeFixture,
  text: string,
  name = 'capture',
): PipelineCandidate & { memoryId: string } {
  const candidate = proposedCandidate(captureChatEvent(fixture, text, name));
  assert.equal(
    candidate.reasonCode,
    'typed-proposal-recorded',
    `durable input must land as a typed proposal: ${JSON.stringify(candidate)}`,
  );
  activateCaptured(fixture, candidate.memoryId);
  return candidate;
}

/** Independent body-path reference used by Core/bootstrap (`memory:<path-without-.md>`). */
export function bodyReference(bodyPath: string): string {
  return `memory:${bodyPath.replace(/\.md$/u, '')}`;
}
