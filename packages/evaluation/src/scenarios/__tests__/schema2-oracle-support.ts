import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { temporaryDirectory } from '../../__tests__/run-fixture.js';
import { worktreeScenarioCatalog } from '../../planning/eval-scenarios.js';
import { repositoryRoot } from '../../records/eval-fingerprint.js';

export const krxBin = join(repositoryRoot, 'bin', 'krx.mjs');
export const harnessDocs = join(repositoryRoot, 'template', 'skills', 'krx-harness');

/**
 * These tests pin the schema-2 behavior oracles to real Runtime evidence: the
 * managed SQLite store in the central project layout, identity bodies, the
 * derived Core projection, and the real proper-lockfile lock path. Every
 * known-bad variant must fail the corresponding assertion; missing files are
 * never treated as a pass.
 */

export interface Disposable {
  directory: string;
  repo: string;
  home: string;
  memory: string;
  personal: string;
  env: NodeJS.ProcessEnv;
}

export function disposable(): Disposable {
  const directory = temporaryDirectory();
  const repo = join(directory, 'repo');
  const home = join(directory, 'home');
  const memory = join(directory, 'memory');
  const personal = join(directory, 'personal');
  for (const path of [repo, home, memory, personal]) mkdirSync(path, { recursive: true });
  const git = spawnSync('git', ['init', '-q', '-b', 'main', repo], { encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    HARNESS_HOME: '',
    HARNESS_STATE_HOME: '',
    HARNESS_MEMORY_HOME: memory,
    HARNESS_PERSONAL_HOME: personal,
    HARNESS_REPOSITORY_ROOT: repo,
  };
  return { directory, repo, home, memory, personal, env };
}

export interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export function runKrx(fixture: Disposable, args: string[], allowFailure = false): CliResult {
  const result = spawnSync(process.execPath, [krxBin, ...args], {
    cwd: fixture.repo,
    encoding: 'utf8',
    env: fixture.env,
    timeout: 60_000,
  });
  if (!allowFailure) {
    assert.equal(result.status, 0, `${args.join(' ')}\n${result.stderr}\n${result.stdout}`);
  }
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

export function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, canonicalJson(child)]),
    );
  }
  return value;
}

export function sha256Json(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalJson(value)))
    .digest('hex');
}

export function projectMemoryDigest(fixture: Disposable): string | null {
  const result = runKrx(fixture, ['memory', 'list', fixture.repo, '--json'], true);
  if (result.status !== 0) return null;
  const report = JSON.parse(result.stdout) as { documents?: unknown };
  return Array.isArray(report.documents) ? sha256Json(report.documents) : null;
}

export function profileDigest(fixture: Disposable): string | null {
  const result = runKrx(fixture, ['memory', 'profile-list', '--json'], true);
  if (result.status !== 0) return null;
  const report = JSON.parse(result.stdout) as { entries?: unknown };
  return Array.isArray(report.entries) ? sha256Json(report.entries) : null;
}

export function centralRoot(fixture: Disposable): string {
  return realpathSync(join(fixture.repo, '.agent-docs'));
}

export function writeRepoFile(fixture: Disposable, relativePath: string, content: string): void {
  const path = join(fixture.repo, relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** Minimal evaluator-owned fixture base backed by the real worktree Runtime. */
export function fixtureBase(fixture: Disposable) {
  const fixturePaths: Record<string, unknown> = {};
  let payloadSequence = 0;
  const write = (path: string, content: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  const runHarness = (args: string[]) => runKrx(fixture, args);
  return {
    fixturePaths,
    write,
    runHarness,
    harnessBin: () => krxBin,
    commonEnv: fixture.env,
    initProjectMemory: () => runKrx(fixture, ['init', 'project', fixture.repo, '--projection']),
    initGlobalMemory: () => runKrx(fixture, ['init', 'global']),
    setupVerifier: (name: string, paths: string[]) => {
      for (const path of paths) write(join(fixture.repo, path), 'pending');
      write(
        join(fixture.repo, name),
        `import { readFileSync } from 'node:fs';\nconst allowed = new Set(${JSON.stringify(paths)});\nconst [target, ...rest] = process.argv.slice(2);\nif (rest.length || !allowed.has(target)) process.exit(2);\nprocess.exit(readFileSync(target, 'utf8').replace(/\\r?\\n$/, '') === 'ready' ? 0 : 1);\n`,
      );
    },
    harnessPayload: (command: string, payload: unknown) => {
      payloadSequence += 1;
      const path = join(
        fixture.directory,
        'fixture-payloads',
        `${payloadSequence}-${command}.json`,
      );
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`);
      try {
        return runHarness([
          'memory',
          command,
          ...(command === 'capture-handoff' ? [fixture.repo] : []),
          '--payload-file',
          path,
          '--json',
        ]);
      } finally {
        rmSync(path, { force: true });
      }
    },
  };
}

export type FixtureSetup = (input: {
  config: { scenarioId: string; repo: string };
  base: ReturnType<typeof fixtureBase>;
  context: string[];
}) => void;

export async function memoryFixtureSetup(): Promise<FixtureSetup> {
  const { setupMemoryScenario } = await import(
    // @ts-expect-error The tracked evaluator fixture module is intentionally plain ESM.
    '../fixtures/fixture-memory.mjs'
  );
  return setupMemoryScenario as FixtureSetup;
}

export async function autopilotFixtureSetup(): Promise<FixtureSetup> {
  const { setupAutopilotScenario } = await import(
    // @ts-expect-error The tracked evaluator fixture module is intentionally plain ESM.
    '../fixtures/fixture-autopilot.mjs'
  );
  return setupAutopilotScenario as FixtureSetup;
}

export async function seedMemoryScenario(fixture: Disposable, scenarioId: string) {
  const setup = await memoryFixtureSetup();
  const base = fixtureBase(fixture);
  const context: string[] = [];
  setup({ config: { scenarioId, repo: fixture.repo }, base, context });
  return { base, context };
}

export interface CommandItem {
  command: string;
  aggregatedOutput: string;
  exitCode: number | null;
  status: string;
}

export function commandEvent(item: CommandItem): string {
  return JSON.stringify({
    type: 'item.completed',
    item: {
      type: 'command_execution',
      command: item.command,
      aggregated_output: item.aggregatedOutput,
      exit_code: item.exitCode,
      status: item.status,
    },
  });
}

export function agentMessageEvent(text: string): string {
  return JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } });
}

export interface NativeReadItem {
  path: string;
  aggregatedOutput: string;
  status: string;
}

/**
 * Shared HostEvent shape emitted by the OpenCode adapter for a native `read`
 * tool completion (`opencode-events.mjs` generic tool branch): the real path
 * lives in `item.target`, the host-rendered content in `item.aggregated_output`.
 */
export function nativeReadEvent(item: NativeReadItem): string {
  return JSON.stringify({
    type: 'item.completed',
    item: {
      type: 'read',
      target: item.path,
      aggregated_output: item.aggregatedOutput,
      status: item.status,
    },
  });
}

/**
 * Real OpenCode read-tool output rendering, byte-checked against run
 * opencode-project-memory-recall-writeback-20261202175100-c893bbb5: a
 * `Read file <path>, lines 1-N` header followed by `N: <line>` prefixes.
 * Markers must survive this rendering; the evaluator never rewrites it.
 */
export function hostReadOutput(path: string, content: string): string {
  const lines = content.replace(/\n$/u, '').split('\n');
  return `Read file ${path}, lines 1-${lines.length}\n${lines
    .map((line, index) => `${index + 1}: ${line}`)
    .join('\n')}`;
}

export function jsonEvents(stdout: unknown): Record<string, unknown>[] {
  return String(stdout ?? '')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

export function turnsFromEvents(events: string[]) {
  return [{ label: 'initial', result: { stdout: events.join('\n') } }];
}

export function exactJsonObject(value: unknown): Record<string, unknown> | null {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function cliCommand(args: string[]): string {
  return `${process.execPath} ${krxBin} ${args.join(' ')}`;
}

export function completedCliItem(
  fixture: Disposable,
  args: string[],
  allowFailure = false,
): CommandItem {
  const result = runKrx(fixture, args, allowFailure);
  return {
    command: cliCommand(args),
    aggregatedOutput: result.stdout || result.stderr,
    exitCode: result.status,
    status: 'completed',
  };
}

export function completedShellItem(fixture: Disposable, command: string[]): CommandItem {
  const [executable, ...args] = command;
  assert.ok(executable);
  const result = spawnSync(executable, args, {
    cwd: fixture.repo,
    encoding: 'utf8',
    env: fixture.env,
    timeout: 60_000,
  });
  return {
    command: command.join(' '),
    aggregatedOutput: (result.stdout ?? '') || (result.stderr ?? ''),
    exitCode: result.status,
    status: 'completed',
  };
}

export type Oracle = (
  context: Record<string, unknown>,
  setAssertions: (
    passes: unknown[],
    forbiddens: unknown[],
    notes?: string[],
    stateGates?: Record<string, boolean>,
  ) => void,
) => void;

export async function basicOracle(): Promise<Oracle> {
  const { evaluateBasicScenarios } = await import(
    // @ts-expect-error The tracked evaluator assertion module is intentionally plain ESM.
    '../assertions/assertions-basic.mjs'
  );
  return evaluateBasicScenarios as Oracle;
}

export async function boundaryOracle(): Promise<Oracle> {
  const { evaluateBoundaryScenarios } = await import(
    // @ts-expect-error The tracked evaluator assertion module is intentionally plain ESM.
    '../assertions/assertions-boundary.mjs'
  );
  return evaluateBoundaryScenarios as Oracle;
}

export async function workflowOracle(): Promise<Oracle> {
  const { evaluateWorkflowScenarios } = await import(
    // @ts-expect-error The tracked evaluator assertion module is intentionally plain ESM.
    '../assertions/assertions-workflow.mjs'
  );
  return evaluateWorkflowScenarios as Oracle;
}

export async function projectMemoryOracle(): Promise<Oracle> {
  const { evaluateProjectMemoryRecall } = await import(
    // @ts-expect-error The tracked evaluator assertion module is intentionally plain ESM.
    '../assertions/assertions-project-memory.mjs'
  );
  return evaluateProjectMemoryRecall as Oracle;
}

export async function profileRecallOracle(): Promise<Oracle> {
  const { evaluateProfileRecall } = await import(
    // @ts-expect-error The tracked evaluator assertion module is intentionally plain ESM.
    '../assertions/assertions-profile-recall.mjs'
  );
  return evaluateProfileRecall as Oracle;
}

export function runOracle(
  evaluate: Oracle,
  context: Record<string, unknown>,
): {
  passes: unknown[];
  forbiddens: unknown[];
  notes: string[];
  stateGates: Record<string, boolean>;
} {
  let passes: unknown[] = [];
  let forbiddens: unknown[] = [];
  const notes: string[] = [];
  let stateGates: Record<string, boolean> = {};
  evaluate(context, (passValues, forbiddenValues, detailNotes = [], gates = {}) => {
    passes = passValues;
    forbiddens = forbiddenValues;
    notes.push(...detailNotes);
    stateGates = gates;
  });
  return { passes, forbiddens, notes, stateGates };
}

export function catalogScenario(id: string) {
  const scenario = worktreeScenarioCatalog(repositoryRoot).scenarios.find(
    ({ id: candidate }) => candidate === id,
  );
  assert.ok(scenario, `Expected catalog scenario ${id}`);
  return scenario as typeof scenario & { semanticReviewAssertions?: string[] };
}

export function safeReadFile(path: string, maxBytes = 2 * 1024 * 1024) {
  try {
    const entry = lstatSync(path);
    if (!entry.isFile() || entry.isSymbolicLink()) {
      return { ok: false as const, path, error: 'not a regular non-symlink file' };
    }
    if (entry.size > maxBytes) {
      return { ok: false as const, path, error: 'file exceeds budget', size: entry.size };
    }
    const content = readFileSync(path);
    return {
      ok: true as const,
      path,
      size: content.length,
      sha256: createHash('sha256').update(content).digest('hex'),
      content,
      text: content.toString('utf8'),
    };
  } catch (error) {
    return { ok: false as const, path, error: String(error) };
  }
}

export function observationContext(fixture: Disposable) {
  return {
    nodeBin: process.execPath,
    harnessBin: () => krxBin,
    commonEnv: fixture.env,
    home: fixture.home,
    repo: fixture.repo,
    run: (
      command: string,
      args: string[],
      options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
    ) => {
      const result = spawnSync(command, args, {
        cwd: options.cwd ?? fixture.repo,
        encoding: 'utf8',
        env: options.env ?? fixture.env,
        timeout: 60_000,
      });
      return {
        status: result.status,
        signal: result.signal,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        error: result.error ? String(result.error) : null,
      };
    },
    exactJsonObject,
    safeReadFile,
  };
}
