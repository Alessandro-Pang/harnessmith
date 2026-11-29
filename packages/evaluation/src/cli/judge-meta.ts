import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import {
  defaultHeldOutSetPath,
  defaultRubricPath,
  readCalibrationSet,
  readRubric,
  verifyRubricBinding,
} from '../scoring/model/calibration.js';
import { type JudgeBinding, parseJudgeBinding } from '../scoring/model/judge-binding.js';
import { defaultMetaEvalPolicy, runJudgeMetaEvaluation } from '../scoring/model/meta-eval.js';
import type { JudgeOutcome } from '../scoring/model/semantic-judge.js';

function readVerdictEvidence(path: string): {
  verdicts: Record<string, JudgeOutcome>;
  binding: JudgeBinding | null;
} {
  const value = JSON.parse(readFileSync(path, 'utf8')) as {
    verdicts?: unknown;
    binding?: unknown;
  };
  if (
    !value ||
    typeof value !== 'object' ||
    !value.verdicts ||
    typeof value.verdicts !== 'object'
  ) {
    throw new Error('Judge verdicts must be an object with a verdicts record');
  }
  const entries = Object.entries(value.verdicts);
  if (entries.length === 0) throw new Error('Judge verdicts record must not be empty');
  const verdicts = Object.fromEntries(
    entries.map(([id, outcome]) => {
      if (!['passed', 'failed', 'inconclusive'].includes(String(outcome))) {
        throw new Error(`Invalid judge verdict for ${id}`);
      }
      return [id, outcome as JudgeOutcome];
    }),
  );
  const binding =
    value.binding === undefined || value.binding === null ? null : parseJudgeBinding(value.binding);
  return { verdicts, binding };
}

export function runJudgeMetaCli(args: {
  setPath?: string;
  rubricPath?: string;
  verdictsPath: string;
  outputPath?: string;
}): { exitCode: number; report: ReturnType<typeof runJudgeMetaEvaluation> } {
  const setPath = args.setPath ?? defaultHeldOutSetPath;
  const rubricPath = args.rubricPath ?? defaultRubricPath;
  const set = readCalibrationSet(setPath);
  const rubric = readRubric(rubricPath);
  const bindingErrors = verifyRubricBinding(set, rubric);
  if (bindingErrors.length > 0) throw new Error(bindingErrors.join('; '));
  const evidence = readVerdictEvidence(args.verdictsPath);
  const report = runJudgeMetaEvaluation(set, evidence.verdicts, defaultMetaEvalPolicy, {
    rubric,
    verdictBinding: evidence.binding,
  });
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  if (args.outputPath) writeFileSync(args.outputPath, serialized, { flag: 'wx' });
  else process.stdout.write(serialized);
  return { exitCode: report.gate.result === 'passed' ? 0 : 1, report };
}

function program(): Command {
  return new Command()
    .name('eval-judge-meta')
    .description('Evaluate a judge against labeled calibration evidence')
    .option('--set <path>', 'calibration or held-out set', defaultHeldOutSetPath)
    .option('--rubric <path>', 'judge rubric', defaultRubricPath)
    .requiredOption(
      '--verdicts <path>',
      'JSON file with a verdicts record and optional judge binding; without a binding the report stays advisory-only',
    )
    .option('--output <path>', 'new report path; stdout when omitted');
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const options = program().parse().opts();
  try {
    const result = runJudgeMetaCli({
      setPath: options.set,
      rubricPath: options.rubric,
      verdictsPath: options.verdicts,
      outputPath: options.output,
    });
    process.exitCode = result.exitCode;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
