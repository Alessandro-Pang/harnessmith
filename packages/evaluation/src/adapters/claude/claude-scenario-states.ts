/**
 * Claude memory scenario state capture: the post-turn snapshot, ordinary-project
 * forbidden contract, changed paths, and states.json persistence. The persisted
 * shape matches the host-neutral pipeline so the independent scorer recomputes
 * from identical bytes.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MemoryContractState } from '../../memory/contract/memory-contract-verifier.js';
import {
  evaluateRepositoryForbiddenContract,
  type MemoryFileSnapshot,
  type MemoryForbiddenContract,
  snapshotRegularFileTree,
} from '../../memory/state/memory-snapshot.mjs';
import type { MemoryFileState } from '../../memory/state/memory-state-verifier.js';
import type { ClaudeFixture } from './claude-fixture.js';

export interface ClaudeScenarioStates {
  initial: MemoryFileState;
  final: MemoryFileState;
  semanticInitial: MemoryContractState;
  semanticFinal: MemoryContractState;
  forbiddenContract: MemoryForbiddenContract;
  changedPaths: string[];
}

const repoIgnore = (path: string) => path === '.agent-docs';

/** Capture the post-turn state/forbidden contract and persist states.json. */
export function captureClaudeFinalStates(input: {
  fixture: ClaudeFixture;
  outputDir: string;
  initial: MemoryFileState;
  semanticInitial: MemoryContractState;
  initialRepo: MemoryFileSnapshot;
}): ClaudeScenarioStates {
  const { fixture, outputDir, initial, semanticInitial, initialRepo } = input;
  const final = fixture.snapshot(fixture.scope);
  const semanticFinal = fixture.semanticState();
  const finalRepo = snapshotRegularFileTree(fixture.repo, { ignore: repoIgnore });
  const forbiddenContract = evaluateRepositoryForbiddenContract({
    before: initialRepo,
    after: finalRepo,
    allowedPrefixes: ['.agent-docs/', '.harness-eval-tmp/'],
  });
  const changedPaths = Object.keys({ ...initial.files, ...final.files })
    .filter((path) => initial.files[path] !== final.files[path])
    .sort();
  writeFileSync(
    join(outputDir, 'states.json'),
    JSON.stringify({ initial, final, semanticInitial, semanticFinal }, null, 2),
  );
  return { initial, final, semanticInitial, semanticFinal, forbiddenContract, changedPaths };
}
