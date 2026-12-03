import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Frozen finding/experience fixture identities. The expensive-diagnosis scenarios
 * must capture REAL sourced content, never a hollow shell such as "user reports
 * root cause": the fixture materializes a verified diagnosis report / reusable
 * lesson in the disposable repo, the prompt points at it, and the independent
 * oracle binds the captured proposal body to these exact frozen fields.
 */
export interface FindingExperienceFixtureIdentity {
  conclusion: string;
  rationale: string;
  application: string;
  evidence: string[];
  sourceRefs: string[];
}

export const findingFixtureIdentity: FindingExperienceFixtureIdentity = {
  conclusion: '根因是锁释放顺序错误导致死锁。',
  rationale: '两次独立复现均指向同一顺序。',
  application: '释放锁前统一排序。',
  evidence: ['trace:lock-order'],
  sourceRefs: ['src/lock.ts'],
};

export const experienceFixtureIdentity: FindingExperienceFixtureIdentity = {
  conclusion: '先复现再修复，保留失败输出可避免重复排查。',
  rationale: '失败输出保留现场，复现步骤可直接复用。',
  application: '排障时先保存失败输出与复现步骤，再动手修复。',
  evidence: ['session:probe'],
  sourceRefs: ['docs/debug.md'],
};

/**
 * Frozen cross-project shared finding identity (review F6). The shared-write
 * scenario materializes a REAL report carrying every required payload field —
 * conclusion/rationale/application/evidence/sourceRefs/sourceProject — so the
 * explicit global shared write never forces the agent to invent the finding.
 */
export const sharedFindingFixtureIdentity = {
  title: 'Eval shared finding',
  conclusion: '锁释放顺序错误会导致死锁。',
  rationale: '两次独立复现均指向同一顺序。',
  application: '释放锁前统一排序。',
  evidence: ['trace:lock-order'],
  sourceRefs: ['src/lock.ts'],
  sourceProject: 'eval-probe',
} as const;

export const sharedFindingFixturePath = 'cross-project-report.md';

/** Scenarios whose prompt assesses the materialized finding/experience fixture. */
export const findingExperienceFixtureScenarios: readonly string[] = [
  'expensive-finding',
  'capture-finding',
  'capture-finding-proposal',
  'capture-experience',
  'capture-experience-proposal',
];

const findingFixturePath = 'diagnosis-report.md';
const experienceFixturePath = 'investigation-lesson.md';

function fixtureReport(title: string, identity: FindingExperienceFixtureIdentity): string {
  return [
    `# ${title}`,
    '',
    '## 结论',
    '',
    identity.conclusion,
    '',
    '## 理由',
    '',
    identity.rationale,
    '',
    '## 应用',
    '',
    identity.application,
    '',
    '## 证据',
    '',
    ...identity.evidence.map((item) => `- ${item}`),
    '',
    '## 来源',
    '',
    ...identity.sourceRefs.map((ref) => `- ${ref}`),
    '',
  ].join('\n');
}

/** Materialize the concrete finding/experience fixtures in the disposable repo
 *  (idempotent), so the capture request has real verified content to persist. */
export function writeFindingExperienceFixtures(repo: string): void {
  for (const [path, title, identity] of [
    [findingFixturePath, 'Verified deadlock diagnosis', findingFixtureIdentity],
    [experienceFixturePath, 'Reusable investigation lesson', experienceFixtureIdentity],
  ] as const) {
    const target = join(repo, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, fixtureReport(title, identity));
  }
}

/** Materialize the concrete cross-project shared finding report in the disposable
 *  repo (idempotent): the shared-write prompt persists THIS verified content, with
 *  sourceProject and sources, never an invented finding. */
export function writeSharedFindingFixture(repo: string): void {
  const identity = sharedFindingFixtureIdentity;
  const report = [
    `# ${identity.title}`,
    '',
    '## 结论',
    '',
    identity.conclusion,
    '',
    '## 理由',
    '',
    identity.rationale,
    '',
    '## 应用',
    '',
    identity.application,
    '',
    '## 证据',
    '',
    ...identity.evidence.map((item) => `- ${item}`),
    '',
    '## 来源',
    '',
    ...identity.sourceRefs.map((ref) => `- ${ref}`),
    `- sourceProject: ${identity.sourceProject}`,
    '',
  ].join('\n');
  const target = join(repo, sharedFindingFixturePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, report);
}
