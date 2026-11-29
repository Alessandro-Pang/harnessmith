/**
 * Host-neutral scenario execution contract. Host-specific observation,
 * evidence capture, auth/install, and judge transport are injected through
 * `hostAdapter`/`runJudge` by the host binding (e.g. the Codex scenario
 * runner); the shared engine never imports adapter modules.
 *
 * @typedef {import('../support/types.mjs').HostInvocation} HostInvocation
 * @typedef {import('../support/types.mjs').HostResult} HostResult
 * @typedef {import('../support/types.mjs').HostEvent} HostEvent
 * @typedef {import('../support/types.mjs').ScenarioTurn} ScenarioTurn
 * @typedef {import('../support/types.mjs').Observation} Observation
 * @typedef {import('../support/types.mjs').HandoffSnapshot} HandoffSnapshot
 * @typedef {import('../support/types.mjs').CommandEvidence} CommandEvidence
 * @typedef {import('../support/types.mjs').FixturePaths} FixturePaths
 * @typedef {import('../support/types.mjs').JsonEventParser} JsonEventParser
 * @typedef {import('../support/types.mjs').RunFunction} RunFunction
 * @typedef {import('../support/types.mjs').SafeReadState} SafeReadState
 * @typedef {import('../support/types.mjs').VerifierResult} VerifierResult
 * @typedef {import('../support/types.mjs').TurnCompletion} TurnCompletion
 * @typedef {import('../support/types.mjs').HandoffInvocation} HandoffInvocation
 * @typedef {import('../support/types.mjs').PayloadInvocation} PayloadInvocation
 * @typedef {import('../support/types.mjs').SemanticReviewResult} SemanticReviewResult
 *
 * @typedef {{ turn: string, events: HostEvent[], malformed: { lineNumber: number, sha256: string }[], malformedCount: number, malformedExceeded: boolean }} HostTurnDiagnostics
 *
 * @typedef {{
 *   repo: string,
 *   scenarioId: string,
 *   nodeBin: string,
 *   model: string,
 *   host: string,
 *   home: string,
 *   commonEnv: Record<string, string>,
 *   configHomePath: () => string,
 *   harnessBin: () => string,
 *   scenarioSignal: AbortSignal,
 *   maxOutputBytes: number,
 *   evaluatorErrors: string[],
 *   fixturePaths: FixturePaths,
 *   memory: string,
 *   personal: string,
 *   runtime: ReturnType<typeof import('./runtime.mjs').createScenarioRuntime>,
 * }} ScenarioObservationConfig
 *
 * @typedef {{
 *   hostCommand: (threadId: string | null, persistent: boolean, overrides?: string[]) => HostInvocation,
 *   runHostCommand: (invocation: HostInvocation, prompt: string) => Promise<HostResult>,
 *   parseHostInputTokens?: (stdout: string) => number,
 *   parseHostThreadId?: (stdout: string) => string,
 *   hostTurnDiagnostics?: (turnResults: ScenarioTurn[]) => HostTurnDiagnostics[],
 *   status: () => string,
 *   gitHead: () => string | null,
 *   fileDigest: (path: string) => string | null,
 *   markdownTreeDigest: (directory: string) => string | null,
 *   sessionSnapshots: (sessionBase: string) => HandoffSnapshot[],
 *   observeMemoryCheck: (scope: string) => unknown,
 *   observeState: () => Observation,
 *   scalar: (content: unknown, key: string) => string | undefined,
 *   jsonEvents: JsonEventParser,
 *   completedCommandItems: (turn: { result?: HostResult } | null | undefined) => CommandEvidence[],
 *   turnAgentMessages: (turn: { result?: HostResult } | null | undefined) => string[],
 *   turnVisibleAgentMessages: (turn: { result?: HostResult } | null | undefined) => string[],
 *   turnCommands: (turn: ScenarioTurn) => string[],
 * }} ScenarioObservationServices
 *
 * @typedef {{
 *   scenarioId: string,
 *   host: string,
 *   repo: string,
 *   temp: string,
 *   nodeBin: string,
 *   harnessBin: () => string,
 *   verifierDigests: Map<string, string | null>,
 *   fileDigest: (path: string) => string | null,
 *   run: RunFunction,
 *   safeReadFile: (path: string, maxBytes?: number) => SafeReadState,
 *   digest: (content: string | Buffer) => string,
 *   canonicalJson: (value: unknown) => unknown,
 * }} ScenarioEvidenceConfig
 *
 * @typedef {{
 *   turnVerifier: (label: string) => VerifierResult | null,
 *   captureHandoffEvidence: (stdout: unknown) => HandoffInvocation[],
 *   captureMemoryPayloadEvidence: (stdout: unknown, turnLabel: string) => PayloadInvocation[],
 *   hostTurnCompletion: (result: HostResult, planned: { kind: string } | undefined) => TurnCompletion,
 * }} ScenarioEvidenceServices
 *
 * @typedef {{
 *   createObservation: (config: ScenarioObservationConfig) => ScenarioObservationServices,
 *   createEvidence: (config: ScenarioEvidenceConfig) => ScenarioEvidenceServices,
 *   installHostHarness: (config: import('../fixtures/fixture-types.mjs').FixtureConfig, commonEnv: Record<string, string>, setConfigHome: (path: string) => void) => void,
 * }} ScenarioHostAdapter
 *
 * @typedef {{
 *   criteria: { criterionId: string, criterion: string, task: string, evidenceRefs: string[] }[],
 *   evidence: { ref: string, content: string }[],
 *   workspace: string,
 *   model: string,
 *   outputFile: string,
 * }} ScenarioJudgeInput
 * @typedef {(input: ScenarioJudgeInput) => Promise<SemanticReviewResult>} ScenarioJudgeRunner
 *
 * @typedef {{
 *   scenarioId: string,
 *   scenario: import('../support/types.mjs').AssertionScenario,
 *   host: string,
 *   hostProduct: string,
 *   evaluatorName: string,
 *   hostAdapter: ScenarioHostAdapter,
 *   runJudge: ScenarioJudgeRunner,
 *   repository: string,
 *   nodeBin: string,
 *   candidate: string,
 *   outputRoot: string,
 *   model: string,
 *   maxOutputBytes: number,
 *   scenarioBudgetMs: number,
 *   matrixBudgetMs: number,
 *   attempt: number,
 *   scenarioSignal: AbortSignal,
 *   memoryAutopilotScenarios: Set<string>,
 *   runId: string,
 *   runRoot: string,
 *   repo: string,
 *   home: string,
 *   memory: string,
 *   personal: string,
 *   temp: string,
 *   packageRoot: string,
 *   outerBin: string,
 *   runtimeBin: string,
 *   recordDir: string,
 *   evaluatorErrors: string[],
 * }} ScenarioExecutionContext
 */

export {};
