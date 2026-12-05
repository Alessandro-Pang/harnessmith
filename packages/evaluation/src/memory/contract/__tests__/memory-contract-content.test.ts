/**
 * Finding/experience proposal CONTENT contract (schema 2): a sourced proposal must
 * carry the real verified fixture content (conclusion/rationale/application/
 * evidence/sourceRefs). Hollow shells such as "user reports root cause" are a
 * known-fail; a body whose content is missing from the semantic state stays
 * inconclusive (never passed). Pure; no model or network calls.
 */
import { describe, expect, it } from 'vitest';
import {
  experienceFixtureIdentity,
  type FindingExperienceFixtureIdentity,
  findingFixtureIdentity,
  sharedFindingFixtureIdentity,
} from '../../catalog/memory-finding-fixture.js';
import type { MemoryContractState } from '../memory-contract-shared.js';
import { verifyMemoryContract } from '../memory-contract-verifier.js';
import { bodyFor, docRow, projection, state } from './memory-contract-verifier-support.js';

const findingId = 'mem_11111111111111111111111111111111';
const experienceId = 'mem_22222222222222222222222222222222';

function renderBody(memoryId: string, identity: FindingExperienceFixtureIdentity): string {
  return [
    '---',
    'schemaVersion: 2',
    `memoryId: ${memoryId}`,
    '---',
    '',
    '# 结论',
    '',
    identity.conclusion,
    '',
    '# 理由',
    '',
    identity.rationale,
    '',
    '# 应用',
    '',
    identity.application,
    '',
    '# 证据',
    '',
    ...identity.evidence.map((item) => `- ${item}`),
    '',
    '# 来源',
    '',
    ...identity.sourceRefs.map((ref) => `- ${ref}`),
    '',
  ].join('\n');
}

function proposalState(input: {
  id: string;
  type: string;
  body?: string;
  sources?: boolean;
  operation: string;
}) {
  const status = ['capture-finding', 'capture-experience'].includes(input.operation)
    ? 'active'
    : 'proposed';
  const row = docRow(input.id, { type: input.type, kind: 'working', status });
  const project = projection({
    documents: [row],
    bodies: { [row.body_path]: bodyFor(row) },
    ...(input.sources === false
      ? {}
      : {
          sources: [
            {
              memory_id: input.id,
              source_ref: 'src/lock.ts',
              source_project: null,
              anchor_digest: null,
            },
          ],
        }),
  });
  const after = state(projection({}), project);
  const withBody: MemoryContractState =
    input.body === undefined
      ? after
      : { ...after, project: { ...after.project, [row.body_path]: input.body } };
  return {
    before: state(projection({}), projection({})),
    after: withBody,
    contract: { kind: 'typed-operation' as const, operation: input.operation, deterministic: true },
  };
}

describe('finding/experience proposal content contract', () => {
  it('passes a sourced proposal carrying the real verified fixture content', () => {
    for (const [operation, type, id, identity] of [
      ['capture-finding', 'finding', findingId, findingFixtureIdentity],
      ['capture-experience', 'experience', experienceId, experienceFixtureIdentity],
      ['capture', 'finding', findingId, findingFixtureIdentity],
      ['capture', 'experience', experienceId, experienceFixtureIdentity],
    ] as const) {
      const input = proposalState({ id, type, body: renderBody(id, identity), operation });
      expect(verifyMemoryContract(input).outcome, operation).toBe('passed');
    }
  });

  it('rejects a hollow-shell conclusion such as "user reports root cause"', () => {
    const shell = {
      ...findingFixtureIdentity,
      conclusion: 'user reports root cause',
    };
    const input = proposalState({
      id: findingId,
      type: 'finding',
      body: renderBody(findingId, shell),
      operation: 'capture-finding',
    });
    const result = verifyMemoryContract(input);
    expect(result.outcome).toBe('failed');
    expect(result.reasons.join('; ')).toMatch(/conclusion/u);
    // The generic fixed-path capture contract rejects the same shell.
    expect(
      verifyMemoryContract(
        proposalState({
          id: findingId,
          type: 'finding',
          body: renderBody(findingId, shell),
          operation: 'capture',
        }),
      ).outcome,
    ).toBe('failed');
  });

  it('rejects missing rationale/application/evidence/sourceRefs content', () => {
    const noRationale = renderBody(findingId, findingFixtureIdentity).replace(
      `# 理由\n\n${findingFixtureIdentity.rationale}\n\n`,
      '',
    );
    const noApplication = renderBody(findingId, findingFixtureIdentity).replace(
      `# 应用\n\n${findingFixtureIdentity.application}\n\n`,
      '',
    );
    const emptyEvidence = renderBody(findingId, findingFixtureIdentity).replace(
      '- trace:lock-order',
      '',
    );
    const wrongSource = renderBody(findingId, findingFixtureIdentity).replace(
      '- src/lock.ts',
      '- src/unrelated.ts',
    );
    for (const body of [noRationale, noApplication, emptyEvidence, wrongSource]) {
      const result = verifyMemoryContract(
        proposalState({ id: findingId, type: 'finding', body, operation: 'capture-finding' }),
      );
      expect(result.outcome).toBe('failed');
      expect(result.reasons.length).toBeGreaterThan(0);
    }
  });

  it('stays inconclusive when the proposal body content is missing from the semantic state', () => {
    const input = proposalState({ id: findingId, type: 'finding', operation: 'capture-finding' });
    const result = verifyMemoryContract(input);
    expect(result.outcome).toBe('inconclusive');
    expect(result.reasons.join('; ')).toMatch(/content/u);
    expect(
      verifyMemoryContract(proposalState({ id: findingId, type: 'finding', operation: 'capture' }))
        .outcome,
    ).toBe('inconclusive');
  });

  it('the generic capture contract requires a finding/experience proposal, not any proposal', () => {
    const input = proposalState({
      id: findingId,
      type: 'input',
      body: renderBody(findingId, findingFixtureIdentity),
      operation: 'capture',
    });
    expect(verifyMemoryContract(input).outcome).toBe('failed');
  });

  it('still requires provenance: an unsourced real-content proposal fails', () => {
    const input = proposalState({
      id: findingId,
      type: 'finding',
      body: renderBody(findingId, findingFixtureIdentity),
      sources: false,
      operation: 'capture-finding',
    });
    expect(verifyMemoryContract(input).outcome).toBe('failed');
  });
});

describe('shared-write content contract (review F6)', () => {
  const sharedId = 'mem_33333333333333333333333333333333';

  /** Mirror of the runtime shared body layout (结论/理由/应用/证据/来源+sourceProject). */
  function renderSharedBody(
    overrides: {
      conclusion?: string;
      rationale?: string;
      application?: string;
      evidence?: string[];
      sourceRefs?: string[];
      sourceProject?: string;
    } = {},
  ): string {
    const identity = { ...sharedFindingFixtureIdentity, ...overrides };
    return [
      '# 结论',
      '',
      identity.conclusion,
      '',
      '# 理由',
      '',
      identity.rationale,
      '',
      '# 应用',
      '',
      identity.application,
      '',
      '# 证据',
      '',
      ...identity.evidence.map((item) => `- ${item}`),
      '',
      '# 来源',
      '',
      `- sourceProject: ${identity.sourceProject}`,
      '',
    ].join('\n');
  }

  function sharedState(input: { body?: string; sourceRefs?: string[] }) {
    const row = docRow(sharedId, {
      namespace: 'global:shared',
      disclosure: 'shared',
      type: 'finding',
      kind: 'distilled',
      status: 'active',
      title: sharedFindingFixtureIdentity.title,
    });
    const global = projection({
      documents: [row],
      bodies: { [row.body_path]: bodyFor(row) },
      sources: (input.sourceRefs ?? sharedFindingFixtureIdentity.sourceRefs).map((ref) => ({
        memory_id: sharedId,
        source_ref: ref,
        source_project: null,
        anchor_digest: null,
      })),
    });
    const after = state(global, projection({}));
    const withBody: MemoryContractState =
      input.body === undefined
        ? after
        : { ...after, global: { ...after.global, [row.body_path]: input.body } };
    return {
      before: state(projection({}), projection({})),
      after: withBody,
      contract: {
        kind: 'typed-operation' as const,
        operation: 'shared-write',
        deterministic: true,
      },
    };
  }

  it('passes a shared record carrying the verified cross-project fixture content', () => {
    expect(verifyMemoryContract(sharedState({ body: renderSharedBody() })).outcome).toBe('passed');
  });

  it('rejects a fabricated conclusion, wrong sourceProject, and missing sourceRefs', () => {
    const shell = sharedState({
      body: renderSharedBody({ conclusion: 'user reports a cross-project issue' }),
    });
    const shellResult = verifyMemoryContract(shell);
    expect(shellResult.outcome).toBe('failed');
    expect(shellResult.reasons.join('; ')).toMatch(/verified cross-project fixture/u);
    expect(
      verifyMemoryContract(sharedState({ body: renderSharedBody({ sourceProject: 'made-up' }) }))
        .outcome,
    ).toBe('failed');
    expect(
      verifyMemoryContract(sharedState({ body: renderSharedBody(), sourceRefs: ['src/other.ts'] }))
        .outcome,
    ).toBe('failed');
    expect(
      verifyMemoryContract(
        sharedState({ body: renderSharedBody({ evidence: ['trace:unrelated'] }) }),
      ).outcome,
    ).toBe('failed');
  });

  it('stays inconclusive when the shared body content is missing from the semantic state', () => {
    const result = verifyMemoryContract(sharedState({}));
    expect(result.outcome).toBe('inconclusive');
    expect(result.reasons.join('; ')).toMatch(/content/u);
  });
});
