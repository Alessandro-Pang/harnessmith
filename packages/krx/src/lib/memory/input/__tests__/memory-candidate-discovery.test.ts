import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';
import { capturedIo, elementAt, harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { runCli } from '../../../../cli.js';
import { discoverMemoryCandidates } from '../memory-candidate-discovery.js';

describe('memory candidate discovery', () => {
  test('recognizes an explicit cross-task review standard as a profile candidate', () => {
    const candidates = discoverMemoryCandidates({
      source: 'chat',
      text: '以后所有 review 都必须先基于当前 diff，逐项给出位置、影响、证据和最小修复方向。',
    });

    expect(candidates).toEqual([
      expect.objectContaining({
        kind: 'profile',
        key: 'engineering.review-standard',
        evidence: 'explicit',
        confidence: 'high',
        retention: 'durable',
      }),
    ]);
  });

  test('keeps a task-scoped acceptance requirement out of the global profile', () => {
    const candidates = discoverMemoryCandidates({
      source: 'chat',
      taskId: 'review-current-change',
      text: '本次评审必须先检查当前 diff，再报告可定位的问题。',
    });

    expect(candidates).toEqual([
      expect.objectContaining({
        kind: 'input',
        purpose: 'acceptance',
        retention: 'workstream',
        workstream: 'review-current-change',
      }),
    ]);
  });

  test('does not treat one-shot execution requests as memory candidates', () => {
    expect(
      discoverMemoryCandidates({ source: 'chat', text: '继续实施，完成后告诉我结果。' }),
    ).toEqual([]);
  });

  test('structured facts carry rationale/application/evidence/sourceRefs into the candidate', () => {
    const candidates = discoverMemoryCandidates({
      source: 'tool',
      text: '',
      structured: {
        kind: 'finding',
        conclusion: 'The lock ordering causes the deadlock.',
        rationale: 'Two writers acquire the same locks in opposite order.',
        application: 'Acquire locks in a single canonical order.',
        evidence: ['Reproduced with two concurrent writers.'],
        sourceRefs: ['file:src/locking/memory-lock.ts'],
      },
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.kind).toBe('finding');
    expect(candidates[0]?.text).toBe('The lock ordering causes the deadlock.');
    expect(candidates[0]?.details).toEqual({
      rationale: 'Two writers acquire the same locks in opposite order.',
      application: 'Acquire locks in a single canonical order.',
      evidence: ['Reproduced with two concurrent writers.'],
      sourceRefs: ['file:src/locking/memory-lock.ts'],
    });
    expect(candidates[0]?.sourceDigest).toMatch(/^sha256:[a-f0-9]{64}$/u);
  });

  test('structured facts reject unbounded or malformed evidence and sourceRefs', () => {
    const base = {
      kind: 'finding' as const,
      conclusion: 'A bounded conclusion.',
      evidence: ['ok'],
      sourceRefs: ['test:ok'],
    };
    expect(() =>
      discoverMemoryCandidates({
        source: 'tool',
        text: '',
        structured: { ...base, evidence: ['x'.repeat(501)] },
      }),
    ).toThrow(/evidence/iu);
    expect(() =>
      discoverMemoryCandidates({
        source: 'tool',
        text: '',
        structured: { ...base, sourceRefs: ['x'.repeat(501)] },
      }),
    ).toThrow(/source/iu);
    expect(() =>
      discoverMemoryCandidates({
        source: 'tool',
        text: '',
        structured: { ...base, evidence: ['line one\nline two'] },
      }),
    ).toThrow(/single line/iu);
    expect(() =>
      discoverMemoryCandidates({
        source: 'tool',
        text: '',
        structured: { ...base, evidence: Array.from({ length: 33 }, () => 'ok') },
      }),
    ).toThrow(/evidence/iu);
    expect(() =>
      discoverMemoryCandidates({
        source: 'tool',
        text: '',
        structured: { ...base, rationale: 'x'.repeat(4001) },
      }),
    ).toThrow(/rationale/iu);
    // Empty evidence/refs still discover nothing (existing negative contract).
    expect(
      discoverMemoryCandidates({
        source: 'tool',
        text: '',
        structured: { ...base, evidence: [] },
      }),
    ).toEqual([]);
  });

  test('exposes candidate discovery as a read-only CLI command', () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-memory-candidates-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const payload = join(root, 'event.json');
    mkdirSync(root, { recursive: true });
    writeFileSync(
      payload,
      JSON.stringify({
        source: 'chat',
        text: '以后所有 review 都必须提供证据和最小修复方向。',
      }),
    );
    const io = capturedIo();

    expect(
      runCli(['memory', 'discover-candidates', '--payload-file', payload, '--json'], {
        runtime: harnessRuntime(root),
        io,
      }),
    ).toBe(0);
    expect(JSON.parse(elementAt(io.logs, 0)).candidates[0].key).toBe('engineering.review-standard');
  });

  test('discover-candidates accepts structured facts and emits continuous envelopes', () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-memory-structured-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const event = {
      source: 'tool',
      text: '',
      structured: {
        kind: 'finding',
        conclusion: 'The lock ordering causes the deadlock.',
        rationale: 'Two writers acquire the same locks in opposite order.',
        application: 'Acquire locks in a single canonical order.',
        evidence: ['Reproduced with two concurrent writers.'],
        sourceRefs: ['file:src/locking/memory-lock.ts'],
      },
    };
    const payload = join(root, 'event.json');
    writeFileSync(payload, JSON.stringify(event));
    const io = capturedIo();
    expect(
      runCli(
        [
          'memory',
          'discover-candidates',
          '--payload-file',
          payload,
          '--consume-payload-file',
          '--json',
        ],
        { runtime: harnessRuntime(root), io },
      ),
    ).toBe(0);
    const result = JSON.parse(elementAt(io.logs, 0));
    expect(result.candidates).toHaveLength(1);
    expect(result.envelopes).toHaveLength(1);
    expect(result.envelopes[0].version).toBe(1);
    expect(result.envelopes[0].candidate.sourceDigest).toBe(result.candidates[0].sourceDigest);
    expect(result.envelopes[0].candidate.details.sourceRefs).toEqual([
      'file:src/locking/memory-lock.ts',
    ]);
    expect(existsSync(payload)).toBe(false);
  });

  test('discover-candidates help documents structured facts and the envelope output', () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-memory-discover-help-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const io = capturedIo();
    runCli(['memory', 'discover-candidates', '--help'], { runtime: harnessRuntime(root), io });
    const help = io.logs.join('\n');
    for (const key of [
      'structured',
      'conclusion',
      'rationale',
      'application',
      'evidence',
      'sourceRefs',
      'envelopes',
    ]) {
      expect(help).toMatch(new RegExp(`\\b${key}\\b`, 'u'));
    }
    expect(help).toMatch(/"finding" \| "experience"/u);
  });
});
