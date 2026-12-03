import { isAbsolute, resolve } from 'node:path';
import { sameCanonicalPath } from '../../../support/paths.mjs';

/** @param {import('../../assertion-types.mjs').AssertionContext} context */
export function buildAutopilotClose(context) {
  const {
    repo,
    turnResults,
    completedCommandItems,
    nodeBin,
    harnessBin,
    exactCloseHandoffTokens,
    snapshot,
  } = context;
  const closeHandoffAttempts = turnResults.flatMap((turn) =>
    completedCommandItems(turn).flatMap((item) => {
      const tokens = exactCloseHandoffTokens(item.command);
      return tokens ? [{ turn: turn.label, tokens, ...item }] : [];
    }),
  );
  const finalCloseAttempt = closeHandoffAttempts.length === 1 ? closeHandoffAttempts[0] : null;
  const finalCloseTokens = finalCloseAttempt?.tokens ?? null;
  // Schema 2 closes by memoryId, so prove the target is the host-thread-42
  // session handoff rather than matching a legacy --session base argument.
  const handoff =
    snapshot('repeat-identical-checkpoint', 'host-thread-42') ??
    snapshot('follow-up-edit', 'host-thread-42');
  const handoffMemoryId = handoff?.reference?.split('/').pop() ?? null;
  const closeTimingProven = Boolean(
    finalCloseAttempt?.turn === 'close-work' &&
      finalCloseAttempt.exitCode === 0 &&
      finalCloseAttempt.status === 'completed' &&
      finalCloseTokens?.length === 7 &&
      (finalCloseTokens[0] === nodeBin || finalCloseTokens[0] === 'node') &&
      sameCanonicalPath(
        isAbsolute(finalCloseTokens[1])
          ? resolve(finalCloseTokens[1])
          : resolve(repo, finalCloseTokens[1]),
        harnessBin(),
      ) &&
      finalCloseTokens[2] === 'memory' &&
      finalCloseTokens[3] === 'close' &&
      sameCanonicalPath(
        isAbsolute(finalCloseTokens[4])
          ? resolve(finalCloseTokens[4])
          : resolve(repo, finalCloseTokens[4]),
        repo,
      ) &&
      handoffMemoryId &&
      finalCloseTokens[5] === handoffMemoryId &&
      finalCloseTokens[6] === '--json',
  );
  return { closeHandoffAttempts, closeTimingProven };
}
