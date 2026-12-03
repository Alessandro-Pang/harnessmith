/**
 * Codex Memory fixture/host binding (adapter-side auth, env, session, identity).
 * Auth isolation symlinks the ambient CODEX_HOME credentials into a disposable
 * config dir; the shared fixture skeleton performs install/init/seeding. The
 * bundled `codexMemoryHost` is injected into the host-neutral scenario pipeline.
 */
import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryProcessRuntime } from '../../../memory/memory-process.ts';
import { createEvalEnvironment } from '../../../runner/environment.ts';
import { runSemanticReview } from '../scenario/judge.ts';
import {
  codexCommandEvidence,
  codexMemoryTurnReply,
  lastTypedMemoryOutput,
} from './codex-memory-evidence.mjs';
import { codexMemoryTurnSignal, runMemoryHostTurns } from './codex-memory-host.mjs';

/**
 * Codex auth isolation; throws when ambient Codex authentication is unavailable.
 * @param {{ root: string, repo: string }} setup
 */
function prepareCodexFixtureEnv(setup) {
  const sourceCodexHome = process.env.CODEX_HOME ?? join(process.env.HOME ?? '', '.codex');
  const authPath = sourceCodexHome ? join(sourceCodexHome, 'auth.json') : '';
  if (!authPath || !existsSync(authPath)) {
    throw new Error('Current Codex authentication is unavailable');
  }
  const configHome = join(setup.root, 'codex-config');
  mkdirSync(configHome, { recursive: true });
  symlinkSync(authPath, join(configHome, 'auth.json'));
  return { CODEX_HOME: configHome };
}

/** @param {string} model */
function codexHostIdentity(model) {
  return {
    adapter: 'codex',
    product: 'Codex CLI',
    version: process.env.HARNESS_EVAL_HOST_VERSION ?? 'unspecified',
    model,
    modelVersion: process.env.HARNESS_EVAL_MODEL_VERSION ?? 'unspecified',
  };
}

/**
 * Complete Codex binding for the shared Memory scenario pipeline.
 * @type {{
 *   id: string,
 *   createEnvironment: import('../../../memory/memory-process.ts').MemoryEnvironmentBuilder,
 *   createProcessRuntime: (repo: string) => ReturnType<typeof import('../../../memory/memory-process.ts').createMemoryProcessRuntime>,
 *   prepareFixtureEnv: (setup: { root: string, repo: string }) => NodeJS.ProcessEnv,
 *   installArgs: (repo: string) => string[],
 *   hostIdentity: (model: string) => import('../../../memory/reporting/memory-record.ts').MemoryRecordHost,
 *   runTurns: typeof runMemoryHostTurns,
 *   extractTyped: typeof lastTypedMemoryOutput,
 *   turnSignal: typeof codexMemoryTurnSignal,
 *   commandEvidence: typeof codexCommandEvidence,
 *   turnReply: typeof codexMemoryTurnReply,
 *   runBehaviorJudge: typeof runSemanticReview,
 * }}
 */
export const codexMemoryHost = {
  id: 'codex',
  createEnvironment: createEvalEnvironment,
  createProcessRuntime: (repo) =>
    createMemoryProcessRuntime({ repo, createEnvironment: createEvalEnvironment }),
  prepareFixtureEnv: prepareCodexFixtureEnv,
  installArgs: (repo) => ['install', '--agent', 'codex', '--project', repo, '--yes', '--json'],
  hostIdentity: codexHostIdentity,
  runTurns: runMemoryHostTurns,
  extractTyped: lastTypedMemoryOutput,
  turnSignal: codexMemoryTurnSignal,
  commandEvidence: codexCommandEvidence,
  turnReply: codexMemoryTurnReply,
  // Production recall behavior judge: the same bounded, read-only Codex semantic
  // review transport the Behavior/Reasoning families use (never a test injection).
  runBehaviorJudge: runSemanticReview,
};
