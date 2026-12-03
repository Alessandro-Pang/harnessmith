import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMemoryScenario } from '../../../memory/catalog/memory-catalog.js';
import { verifyMemoryContract } from '../../../memory/contract/memory-contract-verifier.js';
import {
  createMemoryEvaluationRecord,
  memoryCaseSha256,
} from '../../../memory/reporting/memory-record.js';
import { digest } from '../../../memory/state/memory-state.js';
import { verifyMemoryState } from '../../../memory/state/memory-state-verifier.js';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';
import { attemptDirectory } from '../../../suites/evidence/eval-suite-evidence.js';
import type { HostAdapter } from '../../host-adapter.js';
import type { claudeContext, claudeEntry } from './claude-test-helpers.js';

function writeMockMemoryRecord(
  entry: ReturnType<typeof claudeEntry>,
  context: ReturnType<typeof claudeContext>,
  directory: string,
  attempt: number,
): void {
  const catalog = JSON.parse(
    readFileSync(
      join(repositoryRoot, 'packages/evaluation/catalog/memory/scenarios.v1.json'),
      'utf8',
    ),
  );
  const scenario = readMemoryScenario(catalog, entry.sourceId);
  const variant = entry.promptVariant ?? 0;
  const initial = { files: {} };
  const final = { files: {} };
  const semantic = { global: {}, project: {} };
  const contract = scenario.stateContract
    ? {
        ...scenario.stateContract,
        ...(scenario.operation === undefined ? {} : { operation: scenario.operation }),
      }
    : undefined;
  const contractResult = verifyMemoryContract({
    before: semantic,
    after: semantic,
    ...(contract ? { contract } : {}),
  });
  const verification = verifyMemoryState({
    before: initial,
    after: final,
    expectedDecision: scenario.expectedDecision,
    expectedAction: scenario.expectedAction === 'none' ? 'no-change' : scenario.expectedAction,
    actual: { action: 'no-change', reasonCode: 'mock' },
    verifier: { status: 'passed' },
    evidence: { complete: true },
    semantic: { status: contractResult.outcome },
  });
  const verifier = JSON.stringify({
    status: 0,
    stdout: '{"version":2,"valid":true}',
    stderr: '',
  });
  writeFileSync(join(directory, 'verifier.json'), `${verifier}\n`);
  // Independent fixture identity for the status store binding (synthetic mock repo).
  const fixture = {
    version: 1,
    scope: 'project',
    repo: '/mock/repo',
    repoRealpath: '/mock/repo',
    storeRoot: '/mock/store',
  };
  writeFileSync(
    join(directory, 'states.json'),
    JSON.stringify({ initial, final, semanticInitial: semantic, semanticFinal: semantic, fixture }),
  );
  // The independent scorer re-derives the status oracle from persisted command
  // evidence; a passing status record must carry a successful schema-2 report bound
  // to the fixture repo/store (never the unsatisfiable literal `project` token).
  const commands =
    scenario.operation === 'status'
      ? [
          {
            command: 'krx memory status /mock/repo --json',
            output: JSON.stringify({
              version: 2,
              root: '/mock/store',
              storageState: 'managed',
              discoveryRuns: 0,
              candidatesDiscovered: 0,
              candidatesProposed: 0,
              candidatesWritten: 0,
              candidatesSkipped: 0,
              candidatesFailed: 0,
              candidatesUnchanged: 0,
            }),
            turnCompleted: true,
            toolCompleted: true,
            exitCode: 0,
          },
        ]
      : [];
  writeFileSync(join(directory, 'commands.json'), `${JSON.stringify(commands, null, 2)}\n`);
  const record = createMemoryEvaluationRecord({
    host: {
      adapter: 'claude-code',
      product: 'Claude Code',
      version: 'mock',
      model: context.model,
      modelVersion: 'mock',
    },
    caseSha256: memoryCaseSha256(entry.sourceId, variant),
    scenario,
    variant,
    runId: `claude-memory-${entry.sourceId}-${variant}-mock${attempt}`,
    packageVersion: '0.0.0',
    packageArtifactSha256: context.expectedPackageSha256,
    startedAt: new Date().toISOString(),
    action: 'no-change',
    typed: undefined,
    verification,
    initial,
    final,
    changedPaths: [],
    verifier: {
      command: 'mock',
      exitCode: 0,
      passed: true,
      sha256: digest(`${verifier}\n`),
    },
    hostEvaluatorFailed: false,
    criticalForbidden: false,
    contract,
    contractResult,
    semanticInitialDigest: digest(JSON.stringify(semantic)),
    semanticFinalDigest: digest(JSON.stringify(semantic)),
    forbiddenContract: {
      kind: 'ordinary-project-files-unchanged',
      outcome: 'passed',
      criticalForbidden: false,
      changedPaths: [],
      allowedPrefixes: ['.agent-docs/'],
    },
    semanticReviewRequest: undefined,
    outputsCount: 1,
  });
  writeFileSync(join(directory, 'run.json'), `${JSON.stringify(record, null, 2)}\n`);
}

/** Lightweight suite-level mock: writes independently reproducible Core records. */
export function mockClaudeAdapter(): HostAdapter {
  return {
    id: 'claude-code',
    reasoningEffort: 'medium',
    probe: async () => ({ available: true, version: 'mock-cli 2.1.74' }),
    execute: async (entry, attempt, context) => {
      const directory = attemptDirectory(context.outputDir, entry, attempt.attempt);
      mkdirSync(directory, { recursive: true });
      writeMockMemoryRecord(entry, context, directory, attempt.attempt);
      return { outcome: 'passed', termination: 'completed' };
    },
  };
}
