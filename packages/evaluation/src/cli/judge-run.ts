import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { runSemanticReview as runCodexSemanticReview } from '../adapters/codex/scenario/judge.js';
import { runSemanticReview as runOpenCodeSemanticReview } from '../adapters/opencode/scenario/opencode-judge.js';
import {
  type JudgeRunArtifact,
  type JudgeSetCaseRunner,
  runJudgeSet,
} from '../judges/judge-set-run.js';
import {
  defaultHeldOutSetPath,
  defaultRubricPath,
  readCalibrationSet,
  readRubric,
} from '../scoring/model/calibration.js';
import { semanticJudgeModelParameters } from '../scoring/model/judge-binding.js';

/**
 * Judge adapters that actually apply a reasoning effort. Only these can record
 * the shared medium parameters truthfully, which the release gate requires; the
 * OpenCode judge exposes no effort flag and therefore stays advisory-only.
 */
export const judgeAdapters = ['codex', 'opencode'] as const;
export type JudgeAdapter = (typeof judgeAdapters)[number];

/** Injectable dependencies so unit tests never start a real model or host process. */
export type JudgeRunCliDeps = {
  runner?: JudgeSetCaseRunner;
};

/**
 * Run the OpenCode semantic judge over a calibration/held-out set and persist
 * fail-closed verdict evidence (`binding` + `verdicts` + bounded per-case
 * records). The reviewer sees only each case's criterion and evidence; human
 * labels are never read or copied, and a synthetic set is never promoted to a
 * real one. The single output file is written with `wx`, so an existing path is
 * never overwritten and no other file is created.
 */
export async function runJudgeRunCli(
  args: {
    setPath?: string;
    rubricPath?: string;
    model: string;
    outputPath: string;
    judge?: JudgeAdapter;
  },
  deps: JudgeRunCliDeps = {},
): Promise<{ exitCode: number; artifact: JudgeRunArtifact }> {
  const set = readCalibrationSet(args.setPath ?? defaultHeldOutSetPath);
  const rubric = readRubric(args.rubricPath ?? defaultRubricPath);
  const workspace = mkdtempSync(join(tmpdir(), 'kyrbis-judge-run-'));
  const judge = args.judge ?? 'opencode';
  try {
    const runner: JudgeSetCaseRunner =
      deps.runner ??
      (judge === 'codex'
        ? (input) => runCodexSemanticReview(input)
        : (input) => runOpenCodeSemanticReview(input));
    const artifact = await runJudgeSet({
      set,
      rubric,
      model: args.model,
      workspace,
      runner,
      // Only the Codex judge applies the shared medium effort; recording it for an
      // adapter that cannot apply it would be a false claim.
      ...(judge === 'codex' ? { parameters: semanticJudgeModelParameters } : {}),
    });
    writeFileSync(args.outputPath, `${JSON.stringify(artifact, null, 2)}\n`, { flag: 'wx' });
    return { exitCode: 0, artifact };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

export function createJudgeRunProgram(): Command {
  return new Command()
    .name('eval-judge-run')
    .description('Run the OpenCode semantic judge over a set and record verdict evidence')
    .option('--set <path>', 'calibration or held-out set', defaultHeldOutSetPath)
    .option('--rubric <path>', 'judge rubric', defaultRubricPath)
    .option(
      '--judge <adapter>',
      `judge adapter (${judgeAdapters.join(', ')}); only codex applies the release-blocking medium effort`,
      'opencode',
    )
    .requiredOption('--model <provider/model>', 'explicit judge model identity')
    .requiredOption(
      '--output <path>',
      'new verdict-evidence path; fails closed if the file already exists',
    );
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const options = createJudgeRunProgram().parse().opts();
  runJudgeRunCli({
    setPath: options.set,
    rubricPath: options.rubric,
    model: options.model,
    outputPath: options.output,
    judge: options.judge as JudgeAdapter,
  })
    .then((result) => {
      process.exitCode = result.exitCode;
    })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
