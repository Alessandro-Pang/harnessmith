import type { HostSuiteSummary } from '../suites/cli/eval-host-suite.js';
import { evaluationCaseFingerprints } from '../suites/registry/eval-suite-registry.js';

/**
 * Project a verified unified suite into the release gate result. Exact cells use
 * the full registry case identity (`behavior:`/`memory:`/`reasoning:`), and the
 * accompanying `cases` map binds every case to its contract fingerprint so the
 * release state/attestation validate the same full-case matrix rather than the
 * bare behavior-scenario matrix. Inherited coverage stays empty: the current gate
 * only accepts exact artifact coverage from a fresh unified suite.
 */
export function suiteGateResult(
  suite: HostSuiteSummary,
  current: { packageArtifactSha256: string; behaviorSha256: string },
  maxAgeDays: number,
  hosts: string[],
) {
  const exact = suite.results.map((result) => `${suite.host.adapter}/${result.scenarioId}`).sort();
  // verifySuiteEvidence only accepts all-passed suites with a closed circuit, so no
  // infra-blocked cell can reach this result; the field stays empty for schema compatibility.
  return {
    valid: true as const,
    assurance: 'maintainer-attested-structure' as const,
    packageArtifactSha256: current.packageArtifactSha256,
    behaviorSha256: current.behaviorSha256,
    coverageCount: suite.results.length,
    exactArtifactCoverageCount: suite.results.length,
    inheritedBehaviorCoverageCount: 0,
    inheritedFrom: [],
    evidence: { exact, inherited: [], infraBlocked: [] },
    hosts,
    scenarios: suite.results.map((result) => result.scenarioId),
    cases: evaluationCaseFingerprints(),
    maxAgeDays,
  };
}
