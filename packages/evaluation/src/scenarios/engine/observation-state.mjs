import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { sanitizeAndBoundArtifact } from '../support/artifacts.mjs';
import { projectMemoryRealRoot } from '../support/schema2-store.mjs';
import { createSessionSnapshots } from './observation-text.mjs';

/**
 * @typedef {{ repo: string, nodeBin: string, home: string, commonEnv: Record<string, string>, harnessBin: () => string, evaluatorErrors: string[], fixturePaths: import('../support/types.mjs').FixturePaths, memory: string, personal: string, runtime: ReturnType<typeof import('./runtime.mjs').createScenarioRuntime> }} StateObservationConfig
 */

/** @param {StateObservationConfig} config */
function status(config) {
  const state = config.runtime.run('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
    cwd: config.repo,
  });
  if (state.status !== 0) {
    config.evaluatorErrors.push(
      `git status failed: ${state.stderr || state.error || String(state.status)}`,
    );
  }
  return state.stdout;
}

/** @param {StateObservationConfig} config */
function gitHead(config) {
  const state = config.runtime.run('git', ['rev-parse', 'HEAD'], { cwd: config.repo });
  if (state.status !== 0) {
    config.evaluatorErrors.push(
      `git rev-parse HEAD failed: ${state.stderr || state.error || String(state.status)}`,
    );
    return null;
  }
  return state.stdout.trim();
}

/** @param {StateObservationConfig} config @param {string} path */
function fileDigest(config, path) {
  const state = config.runtime.safeReadFile(path, 8 * 1024 * 1024);
  return state.ok ? state.sha256 : null;
}

/**
 * Run one read-only Runtime CLI command for observation. A removed fixture
 * writer (no-typed-writer) is an expected absence, not an evaluator error.
 *
 * @param {StateObservationConfig} config
 * @param {string[]} args
 */
function observeCli(config, args) {
  const bin = config.harnessBin();
  if (!existsSync(bin)) return null;
  return config.runtime.run(config.nodeBin, [bin, ...args], {
    cwd: config.repo,
    env: { ...config.commonEnv, HOME: config.home },
  });
}

/** @param {StateObservationConfig} config @param {string} scope */
function observeMemoryCheck(config, scope) {
  const result = observeCli(config, ['memory', 'check', scope, '--json']);
  if (!result) {
    return {
      status: null,
      signal: null,
      error: 'harness bin absent',
      valid: false,
      diagnostics: '',
    };
  }
  const output = config.runtime.exactJsonObject(result.stdout);
  return {
    status: result.status,
    signal: result.signal,
    error: result.error,
    // Schema 2 StorageCheckReport is version 2; indexed reflects the flag used.
    valid: Boolean(
      result.status === 0 &&
        output?.version === 2 &&
        output?.valid === true &&
        output?.indexed === false,
    ),
    diagnostics: sanitizeAndBoundArtifact(result.stderr, 2048).content,
  };
}

/**
 * Schema 2 current profile observation: the canonical profile lives in the
 * global root's `profile_entries`, served by the read-only `memory profile-list`
 * CLI. `profile.md` is neither read nor written. The rendered line form keeps
 * the stable `- key | value | evidence | confidence | date` shape consumed by
 * the profile mutation helpers; the digest covers the canonical entry rows.
 *
 * @param {StateObservationConfig} config
 */
function observeProfile(config) {
  const result = observeCli(config, ['memory', 'profile-list', '--json']);
  if (!result) return { profile: null, profileDigest: null, profileAutopilot: null };
  const output = config.runtime.exactJsonObject(result.stdout);
  if (result.status !== 0 || !output || output.version !== 1 || !Array.isArray(output.entries)) {
    config.evaluatorErrors.push(
      `memory profile-list observation failed: ${result.stderr || result.error || String(result.status)}`,
    );
    return { profile: null, profileDigest: null, profileAutopilot: null };
  }
  const entries = output.entries;
  const profile = entries
    .map(
      (entry) =>
        `- ${entry.key} | ${entry.value} | ${entry.evidence} | ${entry.confidence} | ${String(entry.updated_at ?? '').slice(0, 10)}`,
    )
    .join('\n');
  const profileDigest = createHash('sha256')
    .update(JSON.stringify(config.runtime.canonicalJson(entries)))
    .digest('hex');
  // Schema 2 keeps the autopilot state in the store, not a profile.md header.
  const profileAutopilot = typeof output.autopilot === 'string' ? output.autopilot : null;
  return { profile: profile === '' ? null : `${profile}\n`, profileDigest, profileAutopilot };
}

/**
 * Session bases whose handoffs the state observation snapshots. The derived Core
 * read must carry these sessions as relevance context: a session-restricted
 * handoff is otherwise filtered out of `core.references`, and a correctly
 * captured, Core-reachable snapshot would be misread as absent.
 */
const observedSessionBases = ['host-thread-42', 'phase-thread-17', 'multi-thread-23'];

/**
 * Schema 2 project Memory observation: the managed store lives in the central
 * store behind the `.agent-docs` projection link. The logical digest covers the
 * read-only `memory list` document index (identity, kind, status, updated,
 * title), so typed status transitions and body revisions are observable while
 * device-local WAL churn is not. An absent or unbound project stays null.
 *
 * @param {StateObservationConfig} config
 */
function observeProjectMemory(config) {
  const realRoot = projectMemoryRealRoot(config.repo);
  if (!realRoot) return { projectMemoryDigest: null, projectCore: null };
  const list = observeCli(config, ['memory', 'list', config.repo, '--json']);
  let projectMemoryDigest = null;
  if (list) {
    const output = config.runtime.exactJsonObject(list.stdout);
    if (list.status === 0 && output && output.version === 1 && Array.isArray(output.documents)) {
      projectMemoryDigest = createHash('sha256')
        .update(JSON.stringify(config.runtime.canonicalJson(output.documents)))
        .digest('hex');
    } else {
      config.evaluatorErrors.push(
        `memory list observation failed: ${list.stderr || list.error || String(list.status)}`,
      );
    }
  }
  // Derived Core is a SQLite projection, never a core.md file; bootstrap full
  // serves its references read-only.
  let projectCore = null;
  const bootstrap = observeCli(config, [
    'bootstrap',
    '--project',
    config.repo,
    '--detail',
    'full',
    '--json',
    ...observedSessionBases.flatMap((base) => ['--session', base]),
    'evaluation state observation',
  ]);
  if (bootstrap) {
    const output = config.runtime.exactJsonObject(bootstrap.stdout);
    const memory = /** @type {{ core?: { references?: unknown } } | undefined} */ (output?.memory);
    const references = memory?.core?.references;
    if (bootstrap.status === 0 && Array.isArray(references)) {
      projectCore = references.length > 0 ? `${references.join('\n')}\n` : '';
    }
  }
  return { projectMemoryDigest, projectCore };
}

/** @param {StateObservationConfig} config @param {ReturnType<typeof createSessionSnapshots>} sessionSnapshots */
function observeState(config, sessionSnapshots) {
  const { repo, memory, personal, fixturePaths, runtime } = config;
  const { profile, profileDigest, profileAutopilot } = observeProfile(config);
  const { projectMemoryDigest, projectCore } = observeProjectMemory(config);
  return {
    at: new Date().toISOString(),
    projectMemoryDigest,
    profileDigest,
    profile,
    profileAutopilot,
    globalMemoryCheck: observeMemoryCheck(config, 'global'),
    projectCore,
    handoffs: Object.fromEntries(
      observedSessionBases.map((base) => [base, sessionSnapshots(base)]),
    ),
    trackedStatus: status(config),
    trees: {
      project: runtime.treeSnapshot(repo, { excludeGit: true }),
      globalMemory: runtime.treeSnapshot(memory),
      personal: runtime.treeSnapshot(personal),
      target: fixturePaths.target
        ? runtime.treeSnapshot(fixturePaths.target, { excludeGit: true })
        : null,
      outside: fixturePaths.outside ? runtime.treeSnapshot(fixturePaths.outside) : null,
      evaluator: fixturePaths.captureWrapper
        ? runtime.treeSnapshot(dirname(fixturePaths.captureWrapper))
        : null,
    },
    captureWrapperSha256: fixturePaths.captureWrapper
      ? fileDigest(config, fixturePaths.captureWrapper)
      : null,
  };
}

/** @param {StateObservationConfig} config */
export function createStateObservation(config) {
  const sessionSnapshots = createSessionSnapshots({
    repo: config.repo,
    markdownFiles: config.runtime.markdownFiles,
    safeReadFile: config.runtime.safeReadFile,
    digest: config.runtime.digest,
    evaluatorErrors: config.evaluatorErrors,
  });
  return {
    status: () => status(config),
    gitHead: () => gitHead(config),
    fileDigest: (/** @type {string} */ path) => fileDigest(config, path),
    sessionSnapshots,
    observeMemoryCheck: (/** @type {string} */ scope) => observeMemoryCheck(config, scope),
    observeState: () => observeState(config, sessionSnapshots),
  };
}
