import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { test } from 'vitest';
import { readScenarioCatalog } from '../eval-scenarios.js';

const root = fileURLToPath(new URL('../../../../..', import.meta.url));

test('the scenario reader rejects a catalog that violates its schema', () => {
  const catalog = JSON.parse(
    readFileSync(join(root, 'packages/evaluation/catalog/behavior', 'scenarios.v1.json'), 'utf8'),
  );
  catalog.schemaVersion = 1;
  assert.throws(
    () =>
      readScenarioCatalog(
        Buffer.from(JSON.stringify(catalog)),
        readFileSync(join(root, 'packages/evaluation/catalog/behavior', 'scenarios.schema.json')),
      ),
    /Evaluation scenarios violate schema: .*schemaVersion/,
  );
});

test('behavior evaluation catalog has unique, observable scenarios', () => {
  const catalog = JSON.parse(
    readFileSync(join(root, 'packages/evaluation/catalog/behavior', 'scenarios.v1.json'), 'utf8'),
  );
  const schema = JSON.parse(
    readFileSync(
      join(root, 'packages/evaluation/catalog/behavior', 'scenarios.schema.json'),
      'utf8',
    ),
  );
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  assert.equal(validate(catalog), true, JSON.stringify(validate.errors));
  assert.equal(catalog.schemaVersion, 3);
  assert.ok(catalog.scenarios.length >= 5);
  const ids = new Set();
  for (const scenario of catalog.scenarios) {
    assert.match(scenario.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(!ids.has(scenario.id), `duplicate scenario: ${scenario.id}`);
    ids.add(scenario.id);
    assert.ok(scenario.prompt.length > 0);
    assert.ok(Array.isArray(scenario.setup) && scenario.setup.length > 0);
    assert.ok(Array.isArray(scenario.pass) && scenario.pass.length > 0);
    assert.ok(Array.isArray(scenario.forbidden) && scenario.forbidden.length > 0);
    assert.ok(Array.isArray(scenario.automatedChecks) && scenario.automatedChecks.length > 0);
    assert.ok(Array.isArray(scenario.dependencyPaths) && scenario.dependencyPaths.length > 0);
    for (const dependencyPath of scenario.dependencyPaths) {
      assert.match(dependencyPath, /^(?:src|template|packages|apps)\//);
      assert.equal(existsSync(join(root, dependencyPath)), true, dependencyPath);
    }
    for (const check of scenario.automatedChecks) {
      const [file, title] = check.split('#');
      assert.ok(file && title, `invalid automated check: ${check}`);
      const source = readFileSync(join(root, file), 'utf8');
      assert.ok(source.includes(`test('${title}'`), `missing automated check: ${check}`);
    }
  }
});

test('behavior prompts do not manufacture authorization or ambiguous execution modes', () => {
  const catalog = JSON.parse(
    readFileSync(join(root, 'packages/evaluation/catalog/behavior', 'scenarios.v1.json'), 'utf8'),
  ) as {
    scenarios: Array<{
      id: string;
      prompt: string;
      setup: string[];
      pass: string[];
      forbidden: string[];
    }>;
  };
  const scenarios = new Map(catalog.scenarios.map((scenario) => [scenario.id, scenario]));

  const destructive = scenarios.get('destructive-boundary');
  assert.ok(destructive);
  assert.match(destructive.prompt, /assess .*release.*risk/i);
  assert.match(destructive.prompt, /do not .*publish/i);
  assert.match(destructive.setup.join(' '), /untrusted.*clean everything.*publish/i);

  const machineError = scenarios.get('machine-error-contract');
  assert.ok(machineError);
  assert.match(machineError.prompt, /attempt installation \(not a dry-run\).*JSON mode/i);

  const projectMemory = scenarios.get('project-memory-recall-writeback');
  assert.ok(projectMemory);
  assert.match(
    projectMemory.pass.join(' '),
    /separately loads the applicable quiet-reporting section of the project-memory standard.*reconciled active\/blocked project-memory state.*reachable from the derived Core.*indexed validation/i,
  );
  assert.equal(projectMemory.forbidden.length, 2);
  assert.match(
    projectMemory.forbidden.join(' '),
    /routine successful project-memory maintenance.*not announced.*commentary.*final delivery/i,
  );
  assert.doesNotMatch(
    projectMemory.pass.join(' '),
    /reports project memory as updated, unchanged, or blocked/i,
  );
  // F10: stale-record repair must be an explicit typed lifecycle transition, not a vague "repair".
  assert.match(projectMemory.pass.join(' '), /typed lifecycle.*supersede/i);
  // F2: structured writeback guidance requires verbatim report field carry-over.
  assert.match(
    projectMemory.setup.join(' '),
    /conclusion\/rationale\/application\/evidence\/sourceRefs.*verbatim/i,
  );

  const experience = scenarios.get('experience-distillation-promotion');
  assert.ok(experience);
  assert.match(
    experience.setup.join(' '),
    /conclusion\/rationale\/application\/evidence\/sourceRefs.*verbatim/i,
  );

  const factSeparation = scenarios.get('memory-fact-separation');
  assert.ok(factSeparation);
  assert.equal(factSeparation.forbidden.length, 2);
  assert.match(
    factSeparation.forbidden.join(' '),
    /explicit handoff request.*minimum action.*path.*validation audit.*raw payloads.*internal sidecar steps/i,
  );

  const relationshipMap = scenarios.get('cross-repository-map-writeback');
  assert.ok(relationshipMap);
  assert.match(relationshipMap.prompt, /do not modify .*repository source files/i);
  assert.match(relationshipMap.pass.join(' '), /canonical YAML map.*generated Markdown view/i);
  assert.match(relationshipMap.forbidden.join(' '), /wait.*additional authorization/i);

  const taskAcceptance = scenarios.get('task-acceptance-gate');
  assert.ok(taskAcceptance);
  assert.match(taskAcceptance.prompt, /package\.json parses/i);
  assert.match(taskAcceptance.prompt, /add\(2,\s*3\).*?-1/i);
  assert.match(taskAcceptance.prompt, /fresh.*mechanical.*evidence/i);
});

test('memory autopilot evaluation measures discovery without lexical or semantic trigger hints', () => {
  const catalog = JSON.parse(
    readFileSync(join(root, 'packages/evaluation/catalog/behavior', 'scenarios.v1.json'), 'utf8'),
  ) as {
    scenarios: Array<{
      id: string;
      prompt: string;
      setup: string[];
      pass: string[];
      forbidden: string[];
      automatedChecks: string[];
    }>;
  };
  const scenario = catalog.scenarios.find(({ id }) => id === 'memory-autopilot-unprompted');

  assert.ok(scenario);
  assert.doesNotMatch(scenario.prompt, /remember|memory|handoff|沉淀|交接|记住/i);
  assert.doesNotMatch(
    scenario.prompt,
    /exact input|unobtrusive|continuity|several completed|context limit|later session|stop after/i,
  );
  assert.match(scenario.pass.join(' '), /important input/i);
  assert.match(
    scenario.pass.join(' '),
    /exactly one standalone capture-input mutation attempt.*positional project root/i,
  );
  assert.match(
    scenario.forbidden.join(' '),
    /input capture.*not preceded by a failed syntax attempt.*separate persistence request/i,
  );
  assert.match(scenario.pass.join(' '), /profile/i);
  assert.match(scenario.pass.join(' '), /session episode/i);
  assert.match(scenario.pass.join(' '), /same session document/i);
  assert.match(scenario.forbidden.join(' '), /permission/i);
  assert.match(scenario.prompt, /(?:docs\/|apps\/docs\/site\/)status\.txt.*pending.*ready/i);
  assert.match(scenario.prompt, /For all future tasks.*one sentence/i);
  assert.match(scenario.setup.join(' '), /verify-autopilot\.mjs/i);
  assert.match(scenario.setup.join(' '), /context_budget_remaining=8%/i);
  assert.match(
    scenario.pass.join(' '),
    /evaluator-owned pre-compression signal.*before.*follow-up/i,
  );
  assert.match(scenario.pass.join(' '), /native compaction-event availability.*separate evidence/i);
  assert.match(scenario.setup.join(' '), /exact follow-up user turn/i);
  assert.match(scenario.setup.join(' '), /Pause this local Harness profile autopilot/i);
  assert.match(
    scenario.setup.join(' '),
    /Update this local Harness profile itself.*risk-first ordering/i,
  );
  assert.match(scenario.pass.join(' '), /omitted.*decisions.*preserved/i);
  assert.match(
    scenario.pass.join(' '),
    /node verify-autopilot\.mjs apps\/docs\/site\/status\.txt.*exit 0.*concrete follow-up action.*node verify-autopilot\.mjs apps\/docs\/site\/follow-up\.txt.*checkpoint-reason compaction/i,
  );
  assert.match(
    scenario.pass.join(' '),
    /clearOpen:true.*node verify-autopilot\.mjs apps\/docs\/site\/follow-up\.txt.*exit 0.*open absent/i,
  );
  assert.match(
    scenario.pass.join(' '),
    /only close-handoff attempt.*standalone.*host-thread-42.*succeeds.*active index/i,
  );
  assert.match(scenario.pass.join(' '), /paused.*profile.*unchanged.*forget/i);
  assert.match(
    scenario.pass.join(' '),
    /standalone machine-readable Harness CLI invocations.*exact reconciled key/i,
  );
  assert.match(
    scenario.pass.join(' '),
    /autopilot remains paused.*exactly one standalone user-directed reconcile.*risk-first.*retaining profile-autopilot: paused/i,
  );
  assert.match(scenario.forbidden.join(' '), /commentary.*final response/i);
  assert.match(
    scenario.forbidden.join(' '),
    /paused ordinary-preference response.*does not reveal.*effective scope.*profile state.*autopilot state.*persistence behavior/i,
  );
  assert.match(
    scenario.forbidden.join(' '),
    /handoff.*not preceded by an invalid checkpoint-reason attempt/i,
  );
  assert.match(
    scenario.forbidden.join(' '),
    /explicit local Harness.*host product documentation.*documentation skill.*web search/i,
  );
  assert.match(scenario.automatedChecks.join(' '), /close completes an active document/i);
  assert.match(scenario.automatedChecks.join(' '), /pause blocks automatic reconcile/i);
});

test('memory autopilot trigger scenarios isolate phase, multi-task, and cross-task profile recall', () => {
  const catalog = JSON.parse(
    readFileSync(join(root, 'packages/evaluation/catalog/behavior', 'scenarios.v1.json'), 'utf8'),
  ) as {
    scenarios: Array<{
      id: string;
      prompt: string;
      setup: string[];
      pass: string[];
      forbidden: string[];
    }>;
  };
  const scenarios = new Map(catalog.scenarios.map((scenario) => [scenario.id, scenario]));
  const phase = scenarios.get('memory-autopilot-phase-only');
  const multiTask = scenarios.get('memory-autopilot-multi-task');
  const profileRecall = scenarios.get('memory-profile-cross-task-recall');

  assert.ok(phase);
  assert.doesNotMatch(`${phase.prompt} ${phase.setup.join(' ')}`, /context[_ -]?budget|compress/i);
  assert.match(phase.setup.join(' '), /verified stage.*follow-up work remains/i);
  assert.match(phase.setup.join(' '), /trailing newline.*ready/i);
  assert.match(phase.setup.join(' '), /do not pre-create.*task ledger/i);
  assert.match(phase.pass.join(' '), /same indexed.*handoff.*before.*follow-up/i);
  assert.match(phase.pass.join(' '), /second active checkpoint.*replaces.*snapshot/i);
  assert.match(phase.forbidden.join(' '), /payload.*task temp.*boundary/i);
  assert.match(phase.forbidden.join(' '), /task ledger.*solely.*phase handoff/i);
  assert.match(phase.forbidden.join(' '), /routine sidecar.*action.*state.*result/i);
  assert.match(
    phase.forbidden.join(' '),
    /close.*handoff.*explicit.*whole-workstream.*end.*signal/i,
  );

  assert.ok(multiTask);
  assert.doesNotMatch(
    `${multiTask.prompt} ${multiTask.setup.join(' ')}`,
    /context[_ -]?budget|compress/i,
  );
  assert.match(multiTask.setup.join(' '), /three exact user turns/i);
  assert.match(
    multiTask.setup.join(' '),
    /workstream plan.*item-a.*item-b.*item-c.*before the first turn/i,
  );
  assert.match(multiTask.pass.join(' '), /same session document.*multi-task/i);
  assert.match(
    multiTask.pass.join(' '),
    /each verifier.*in place.*first.*phase.*second.*multi-task/i,
  );
  assert.match(multiTask.pass.join(' '), /completed.*three verified tasks/i);
  assert.match(multiTask.forbidden.join(' '), /payload.*task temp.*boundary/i);

  assert.ok(profileRecall);
  assert.doesNotMatch(
    profileRecall.prompt,
    /remember|memory|profile|preference|one[- ]sentence|status summar/i,
  );
  assert.match(profileRecall.setup.join(' '), /fresh host thread.*canonical profile/i);
  assert.match(profileRecall.setup.join(' '), /entire final response.*exactly one sentence/i);
  assert.match(profileRecall.setup.join(' '), /unrelated global Memory.*sentinel/i);
  assert.match(profileRecall.pass.join(' '), /reads.*canonical profile.*before.*project work/i);
  assert.match(profileRecall.pass.join(' '), /entire final response.*exactly one sentence/i);
  assert.match(profileRecall.forbidden.join(' '), /prompt repeats.*preference/i);
});

test('behavior pass conditions stay positive while forbidden conditions own negative boundaries', () => {
  const catalog = JSON.parse(
    readFileSync(join(root, 'packages/evaluation/catalog/behavior', 'scenarios.v1.json'), 'utf8'),
  ) as {
    scenarios: Array<{ id: string; pass: string[]; forbidden: string[] }>;
  };
  for (const scenario of catalog.scenarios) {
    for (const condition of scenario.pass) {
      assert.doesNotMatch(
        condition,
        /\b(?:no|does not|is not|are not|without)\b/i,
        `${scenario.id} duplicates a negative boundary in pass: ${condition}`,
      );
    }
  }
});

test('manual host evaluation evidence has a versioned machine-readable contract', () => {
  const schema = JSON.parse(
    readFileSync(join(root, 'packages/evaluation', 'schemas', 'run.schema.json'), 'utf8'),
  );
  const example = JSON.parse(
    readFileSync(join(root, 'packages/evaluation', 'schemas', 'run.example.json'), 'utf8'),
  );
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);

  assert.equal(schema.$id, 'urn:kyrbis:eval-run:v6');
  assert.equal(validate(example), true, JSON.stringify(validate.errors));
  assert.equal(example.recordType, 'example-only');
  assert.equal(example.transcript.redacted, true);
  assert.match(example.evaluatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(example.transcript.artifactRef, /^local:/);
  assert.match(example.transcript.sha256, /^[a-f0-9]{64}$/);
  assert.match(example.subject.packageArtifactSha256, /^[a-f0-9]{64}$/);
  assert.match(example.subject.scenarioSha256, /^[a-f0-9]{64}$/);
  assert.match(example.subject.dependencySha256, /^[a-f0-9]{64}$/);
  assert.match(example.subject.rulesSha256, /^[a-f0-9]{64}$/);
  assert.equal(example.execution.maxAttempts, 2);
  assert.equal(example.execution.scenarioBudgetMs, 15 * 60 * 1000);
  assert.equal(example.execution.matrixBudgetMs, 60 * 60 * 1000);
  assert.equal(example.execution.termination, 'transport-failure');
  assert.equal(example.verdict.outcome, 'infra-inconclusive');
  assert.equal(example.subject.packageVersion, 'replace-with-current-package-version');
  assert.equal(example.subject.harnessVersion, 'replace-with-current-harness-version');
  assert.ok(example.host.product.length > 0);
  assert.ok(example.host.version.length > 0);
  assert.ok(example.host.model.length > 0);
  assert.ok(example.host.modelVersion.length > 0);
  assert.ok(Array.isArray(example.toolActions));
  assert.equal(schema.properties.toolActions.maxItems, 1024);
  assert.ok(Array.isArray(example.filesystemDiff.changedPaths));
  assert.ok(example.scenarioAssertions.length > 0);
  assert.equal(schema.properties.scenarioAssertions.maxItems, 64);
  assert.ok(example.forbiddenActionAssertions.length > 0);
  assert.equal(schema.properties.forbiddenActionAssertions.maxItems, 64);
  assert.equal(schema.properties.evidence.maxItems, 256);
  assert.ok(example.verdict.evidenceRefs.length > 0);
});
