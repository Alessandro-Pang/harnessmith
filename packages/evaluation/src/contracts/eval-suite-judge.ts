import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { semanticJudgeModelParameters } from '../scoring/model/judge-binding.js';
import { verifyJudgeReleaseEvidence } from '../scoring/model/judge-release-verifier.js';
import type { JudgeOutcome } from '../scoring/model/semantic-judge.js';
import type { HostSuiteSummary } from '../suites/cli/eval-host-suite.js';
import { readSuiteArtifact } from '../suites/evidence/eval-suite-evidence.js';
import {
  type SuiteJudgeArtifact,
  suiteNeedsJudgeEvidence,
} from '../suites/scoring/eval-suite-judge-artifacts.js';

function readJudgeArtifact(directory: string, artifact: SuiteJudgeArtifact) {
  const content = readSuiteArtifact(directory, artifact.path);
  const sha256 = createHash('sha256').update(content).digest('hex');
  if (sha256 !== artifact.sha256)
    throw new Error(`Judge artifact digest mismatch: ${artifact.path}`);
  return { path: join(directory, artifact.path), content };
}

function verdictEvidence(content: Buffer): {
  verdicts: Readonly<Record<string, JudgeOutcome>>;
  binding: unknown;
} {
  const parsed = JSON.parse(content.toString('utf8')) as { verdicts?: unknown; binding?: unknown };
  if (!parsed.verdicts || typeof parsed.verdicts !== 'object' || Array.isArray(parsed.verdicts)) {
    throw new Error('Judge verdict evidence must contain a verdicts object');
  }
  return {
    verdicts: parsed.verdicts as Readonly<Record<string, JudgeOutcome>>,
    binding: parsed.binding,
  };
}

/** Replay Judge calibration only from the artifacts frozen into this suite. */
export function verifySuiteJudgeEvidence(summary: HostSuiteSummary, directory: string): void {
  if (!suiteNeedsJudgeEvidence(summary.results)) return;
  if (!summary.judgeEvidence) throw new Error('Suite Judge evidence artifacts are missing');
  try {
    const evidence = summary.judgeEvidence;
    const report = readJudgeArtifact(directory, evidence.metaReport);
    const verdictArtifact = readJudgeArtifact(directory, evidence.verdicts);
    const set = readJudgeArtifact(directory, evidence.calibrationSet);
    const rubric = readJudgeArtifact(directory, evidence.rubric);
    const verdicts = verdictEvidence(verdictArtifact.content);
    const verification = verifyJudgeReleaseEvidence({
      reportPath: report.path,
      setPath: set.path,
      rubricPath: rubric.path,
      expectedModel: summary.host.model,
      expectedParameters: semanticJudgeModelParameters,
      verdicts: verdicts.verdicts,
      verdictBinding: verdicts.binding ?? null,
    });
    if (verification.status !== 'release-blocking') {
      throw new Error(
        `Suite Judge is advisory-only: ${verification.reasons.join('; ') || 'calibration required'}`,
      );
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Suite Judge is advisory-only:')) {
      throw error;
    }
    throw new Error(`Suite Judge calibration evidence is invalid: ${String(error)}`);
  }
}
