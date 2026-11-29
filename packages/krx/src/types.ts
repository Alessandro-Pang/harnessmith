export interface Io {
  log(message?: unknown, ...optional: unknown[]): void;
  error(message?: unknown, ...optional: unknown[]): void;
}

export interface Runtime {
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
  readonly harnessRoot: string;
  /** npm package root that ships the bundled Runtime at `dist/krx.mjs`. */
  readonly distributionRoot: string;
  /** Mutable user-data home (`~/.kyrbis`, overridable with `HARNESS_HOME`). */
  readonly harnessHome: string;
  readonly hostAdapter: string;
  readonly docsRoot: string;
  /** Mutable runtime state (`<user-data home>/state`), kept outside the distributed skill. */
  readonly stateRoot: string;
  readonly memoryHome: string;
  readonly projectMemoryStore?: string;
  readonly personalHome: string;
  readonly repositoryRoot: string;
  readonly owner: string;
  /** Test fixtures only. Production runtimes are derived from the verified npm package. */
  readonly identityOverride?: 'test-fixture';
}

export interface ProjectSnapshot {
  requested: string;
  root: string;
  name: string;
  isGitRepository: boolean;
  branch: string | null;
  head: string | null;
  dirty: boolean | null;
  workspaceDigest: string | null;
  status: string[];
  agents: string[];
  docs: boolean;
  memory: { root: string; exists: boolean; initialized: boolean };
  packageManager: string | null;
  packageScripts: string[];
  manifests: string[];
}

export type TaskStatus = 'pending' | 'in_progress' | 'blocked' | 'complete' | 'superseded';
export type AcceptanceStatus = 'pending' | 'passed' | 'failed' | 'inconclusive';

interface TaskBaseline {
  branch: string | null;
  head: string | null;
  dirty: boolean | null;
}

/**
 * Pre-bound mechanical verifier (design §3.2). `task verify` only executes the
 * exact command/args/scopes (or file) fixed here at init/plan time; it never
 * proves that the command semantically satisfies the free-text criterion.
 */
export type TaskVerifier =
  | { kind: 'command' | 'test'; command: string; args: string[]; scopes: string[] }
  | { kind: 'file'; file: string }
  | { kind: 'diff'; scopes: string[] };

interface TaskEvidenceBase {
  producer: 'harness' | 'external';
  verificationPassed: boolean;
  taskId: string;
  criterionId: string | null;
  recordedAt: string;
  cwd: string;
  workspaceId: string;
  head: string | null;
  workspaceDigest: string | null;
  scopeDigests: Array<{ path: string; digest: string }>;
}

interface CommandTaskEvidence extends TaskEvidenceBase {
  type: 'command' | 'test';
  command: string;
  args: string[];
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  outputDigest: string | null;
  verifier?: TaskVerifier;
}

interface ArtifactTaskEvidence extends TaskEvidenceBase {
  type: 'file' | 'diff';
  reference: string;
  artifactDigest: string;
  verifier?: TaskVerifier;
}

interface ObservationTaskEvidence extends TaskEvidenceBase {
  type: 'browser' | 'observation';
  tool: string;
  result: string;
  host?: string;
}

export type TaskEvidence = CommandTaskEvidence | ArtifactTaskEvidence | ObservationTaskEvidence;

interface AcceptanceCriterion {
  id: string;
  description: string;
  verifier?: TaskVerifier;
  status: AcceptanceStatus;
  evidence: TaskEvidence[];
}

interface TaskAcceptanceSummary extends AcceptanceCriterion {
  stale: boolean;
}

export interface TaskCheckpoint {
  time: string;
  summary: string;
  evidence: TaskEvidence[];
  nextAction?: string;
}

export interface TaskRecord {
  schemaVersion: 4;
  id: string;
  objective: string;
  status: TaskStatus;
  created: string;
  updated: string;
  projectRoot: string;
  projectId: string;
  workspaceId: string;
  nextAction: string;
  baseline: TaskBaseline;
  blockedBy: string[];
  acceptance: AcceptanceCriterion[];
  checkpoints: TaskCheckpoint[];
}

export interface TaskBaselineDrift {
  branch: boolean;
  head: boolean;
  dirty: boolean;
  currentBranch: string | null;
  currentHead: string | null;
  currentDirty: boolean | null;
}

export interface TaskSummary {
  id: string;
  objective: string;
  status: TaskStatus;
  updated: string;
  nextAction: string;
  blockedBy: string[];
  acceptance: TaskAcceptanceSummary[];
  lastCheckpoint: TaskCheckpoint | null;
  baselineDrift: TaskBaselineDrift;
}

export type CheckStatus = 'passed' | 'warning' | 'failed';
interface ValidationCheck {
  id: string;
  status: CheckStatus;
  message: string;
  path?: string;
}
export interface ValidationSummary {
  passed: number;
  warning: number;
  failed: number;
}
export interface ValidationReport {
  version: 1;
  checks: ValidationCheck[];
  summary: ValidationSummary;
  valid: boolean;
}
