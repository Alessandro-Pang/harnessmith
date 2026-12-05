import { strict as assert } from 'node:assert';
import { test } from 'vitest';
import {
  buildSemanticJudgePrompt,
  type SemanticReviewCriterion,
  validateSemanticJudgeOutput,
} from '../semantic-review.js';

const MAX_EVIDENCE_BYTES = 256 * 1024;

function criteriaFor(ref: string): SemanticReviewCriterion[] {
  return [
    {
      criterionId: 'c-1',
      criterion: 'The evidence supports the requested outcome.',
      evidenceRefs: [ref],
      task: 'judge-evidence',
    },
  ];
}

function decision(excerpt: string, status: 'passed' | 'failed' | 'inconclusive' = 'passed') {
  return {
    decisions: [
      {
        criterionId: 'c-1',
        status,
        evidence: [{ ref: 'transcript', excerpt }],
        rationale: 'exact excerpt from the supplied evidence',
      },
    ],
  };
}

/** Extract the raw body of one evidence ref block exactly as the judge sees it. */
function evidenceBody(prompt: string, ref: string): string | null {
  const startMarker = `=== EVIDENCE START ref=${JSON.stringify(ref)}`;
  const endMarker = `\n=== EVIDENCE END ref=${JSON.stringify(ref)} ===`;
  const start = prompt.indexOf(startMarker);
  if (start < 0) return null;
  const bodyStart = prompt.indexOf('\n', start);
  if (bodyStart < 0) return null;
  const end = prompt.indexOf(endMarker, bodyStart + 1);
  if (end < 0) return null;
  return prompt.slice(bodyStart + 1, end);
}

function omission(body: string): { marker: string; omittedBytes: number } | null {
  const match = body.match(/\n\[\.\.\. (\d+) bytes omitted \.\.\.\]\n/u);
  if (!match) return null;
  return { marker: match[0], omittedBytes: Number(match[1]) };
}

test('oversized transcripts keep the complete final turn at the tail with an explicit omission marker', () => {
  const finalTurn =
    'FINAL RESPONSE: task complete\nobservation: state file written\n最终答复：偏好已保存，风险优先。';
  const filler =
    'turn: earlier tool observation with enough detail to fill the transcript budget\n';
  const repeats = Math.ceil((MAX_EVIDENCE_BYTES + 4096) / Buffer.byteLength(filler));
  const content = filler.repeat(repeats) + finalTurn;
  assert.ok(Buffer.byteLength(content) > MAX_EVIDENCE_BYTES);
  const prompt = buildSemanticJudgePrompt(criteriaFor('transcript'), [
    { ref: 'transcript', content },
  ]);
  assert.ok(prompt.includes(finalTurn), 'the complete final turn must survive in the prompt');
  const body = evidenceBody(prompt, 'transcript');
  assert.ok(body !== null, 'evidence must be presented as a raw ref block');
  assert.ok(body.endsWith(finalTurn), 'the final turn must be preserved verbatim at the tail');
  assert.ok(Buffer.byteLength(body) <= MAX_EVIDENCE_BYTES);
  assert.ok(body.startsWith(filler.slice(0, 64)), 'the head of the transcript is preserved');
  const omitted = omission(body);
  assert.ok(omitted, 'an explicit byte omission marker is required');
  assert.ok(omitted.omittedBytes > 0);
  const keptBytes = Buffer.byteLength(body) - Buffer.byteLength(omitted.marker);
  assert.equal(omitted.omittedBytes, Buffer.byteLength(content) - keptBytes);
});

test('CJK evidence is bounded by bytes, never splits characters, and never exceeds the limit', () => {
  // 120k code units < 256KiB, but 360k bytes > limit: a code-unit slice removes
  // nothing here yet claims truncation and blows the byte budget.
  const unit = '汉字证据';
  const content = unit.repeat(30_000);
  assert.ok(content.length < MAX_EVIDENCE_BYTES);
  assert.ok(Buffer.byteLength(content) > MAX_EVIDENCE_BYTES);
  const prompt = buildSemanticJudgePrompt(criteriaFor('transcript'), [
    { ref: 'transcript', content },
  ]);
  const body = evidenceBody(prompt, 'transcript');
  assert.ok(body !== null);
  assert.ok(Buffer.byteLength(body) <= MAX_EVIDENCE_BYTES);
  assert.ok(!body.includes('\uFFFD'), 'byte-safe cuts must not produce replacement characters');
  const omitted = omission(body);
  assert.ok(omitted);
  const kept = body.replace(omitted.marker, '');
  assert.ok(kept.startsWith(unit));
  assert.ok(kept.endsWith(unit));
  assert.ok(
    [...kept].every((char) => unit.includes(char)),
    'only complete CJK characters survive',
  );
  // Code units beyond the limit: the old slice emitted roughly 3x the byte limit.
  const dense = '汉'.repeat(200_000);
  const densePrompt = buildSemanticJudgePrompt(criteriaFor('transcript'), [
    { ref: 'transcript', content: dense },
  ]);
  const denseBody = evidenceBody(densePrompt, 'transcript');
  assert.ok(denseBody !== null);
  assert.ok(Buffer.byteLength(denseBody) <= MAX_EVIDENCE_BYTES);
  assert.ok(!denseBody.includes('\uFFFD'));
});

test('within-limit evidence stays verbatim and is never flagged truncated', () => {
  const content = 'state: preference saved\n[truncated]';
  const evidence = [{ ref: 'transcript', content }];
  const prompt = buildSemanticJudgePrompt(criteriaFor('transcript'), evidence);
  const body = evidenceBody(prompt, 'transcript');
  assert.equal(body, content);
  assert.match(prompt, /=== EVIDENCE START ref="transcript" bytes=\d+ truncated=false ===/u);
  const validated = validateSemanticJudgeOutput(
    decision('state: preference saved'),
    criteriaFor('transcript'),
    evidence,
  );
  assert.deepEqual(validated.errors, []);
});

test('multiline evidence is presented raw and only exact multiline excerpts validate', () => {
  const content = 'line one: request\nline two: observation\nline three: final answer';
  const evidence = [{ ref: 'transcript', content }];
  const prompt = buildSemanticJudgePrompt(criteriaFor('transcript'), evidence);
  assert.ok(prompt.includes(content), 'raw newlines must appear exactly as supplied');
  assert.equal(evidenceBody(prompt, 'transcript'), content);
  const valid = validateSemanticJudgeOutput(
    decision('line one: request\nline two: observation'),
    criteriaFor('transcript'),
    evidence,
  );
  assert.deepEqual(valid.errors, []);
  const fabricated = validateSemanticJudgeOutput(
    decision('line one: request\nline two: fabricated'),
    criteriaFor('transcript'),
    evidence,
  );
  assert.ok(fabricated.errors.some((error) => error.includes('exact bounded substring')));
  const normalized = validateSemanticJudgeOutput(
    decision('line one: request line two: observation'),
    criteriaFor('transcript'),
    evidence,
  );
  assert.ok(normalized.errors.some((error) => error.includes('exact bounded substring')));
});

test('decisions citing truncated refs fail closed even when the excerpt survives in the tail', () => {
  const tailSentinel = 'TAIL-SENTINEL-9f3c: final observation preserved';
  const content = `${'x'.repeat(MAX_EVIDENCE_BYTES + 1024)}\n${tailSentinel}`;
  const evidence = [{ ref: 'transcript', content }];
  const prompt = buildSemanticJudgePrompt(criteriaFor('transcript'), evidence);
  assert.ok(prompt.includes(tailSentinel), 'the preserved tail must reach the judge');
  const validated = validateSemanticJudgeOutput(
    decision(tailSentinel),
    criteriaFor('transcript'),
    evidence,
  );
  assert.ok(validated.errors.some((error) => error.includes('decision cites truncated evidence')));
  assert.ok(
    !validated.errors.some((error) => error.includes('exact bounded substring')),
    'the tail excerpt is present and exact; only truncation may block the decision',
  );
  // An excerpt bridging the omitted middle can never be an exact substring.
  const body = evidenceBody(prompt, 'transcript');
  assert.ok(body !== null);
  const omitted = omission(body);
  assert.ok(omitted);
  const parts = body.split(omitted.marker);
  const head = parts[0] ?? '';
  const tail = parts[1] ?? '';
  assert.ok(head.length > 24 && tail.length > 24);
  const bridge = `${head.slice(-24)}\n${tail.slice(0, 24)}`;
  const bridged = validateSemanticJudgeOutput(
    decision(bridge),
    criteriaFor('transcript'),
    evidence,
  );
  assert.ok(bridged.errors.some((error) => error.includes('exact bounded substring')));
  // The safe path stays open: inconclusive without citing the truncated ref.
  const inconclusive = validateSemanticJudgeOutput(
    {
      decisions: [
        {
          criterionId: 'c-1',
          status: 'inconclusive',
          evidence: [],
          rationale: 'transcript truncated; the middle bytes were omitted',
        },
      ],
    },
    criteriaFor('transcript'),
    evidence,
  );
  assert.deepEqual(inconclusive.errors, []);
});

test('oversized ASCII evidence stays within the byte budget including the marker', () => {
  const content = 'x'.repeat(MAX_EVIDENCE_BYTES + 16);
  const prompt = buildSemanticJudgePrompt(criteriaFor('transcript'), [
    { ref: 'transcript', content },
  ]);
  const body = evidenceBody(prompt, 'transcript');
  assert.ok(body !== null);
  assert.ok(Buffer.byteLength(body) <= MAX_EVIDENCE_BYTES);
  const omitted = omission(body);
  assert.ok(omitted);
  const keptBytes = Buffer.byteLength(body) - Buffer.byteLength(omitted.marker);
  assert.equal(omitted.omittedBytes, Buffer.byteLength(content) - keptBytes);
});

test('evidence bounding and prompt rendering are deterministic', () => {
  const content = `${'observation\n'.repeat(30_000)}FINAL: done`;
  const evidence = [{ ref: 'transcript', content }];
  const first = buildSemanticJudgePrompt(criteriaFor('transcript'), evidence);
  const second = buildSemanticJudgePrompt(criteriaFor('transcript'), evidence);
  assert.equal(first, second);
  const a = validateSemanticJudgeOutput(
    decision('FINAL: done'),
    criteriaFor('transcript'),
    evidence,
  );
  const b = validateSemanticJudgeOutput(
    decision('FINAL: done'),
    criteriaFor('transcript'),
    evidence,
  );
  assert.deepEqual(a, b);
});

test('the final prompt line stays a machine-readable JSON index of criteria and bounded evidence', () => {
  // Deterministic judge stand-ins (memory recall production chains) parse the last
  // prompt line as {criteria, evidence}; that contract must survive raw rendering.
  const finalTurn = 'FINAL: 结论先行\nsecond line';
  const content = `${'earlier turn detail\n'.repeat(20_000)}${finalTurn}`;
  const evidence = [{ ref: 'transcript', content }];
  const criteria = criteriaFor('transcript');
  const prompt = buildSemanticJudgePrompt(criteria, evidence);
  const lastLine = prompt.split(/\r?\n/u).at(-1) ?? '';
  const payload = JSON.parse(lastLine) as {
    criteria: SemanticReviewCriterion[];
    evidence: Array<{ ref: string; content: string }>;
  };
  assert.deepEqual(payload.criteria, criteria);
  assert.equal(payload.evidence.length, 1);
  assert.equal(payload.evidence[0]?.ref, 'transcript');
  // The index carries exactly the bounded body the raw block shows.
  assert.equal(payload.evidence[0]?.content, evidenceBody(prompt, 'transcript'));
  assert.ok(payload.evidence[0]?.content.endsWith(finalTurn));
});

test('a complete final-response ref remains citable when only the transcript is truncated', () => {
  const finalResponse = 'Final: proposal recorded; no durable activation claimed.';
  const evidence = [
    {
      ref: 'transcript',
      content: `${'large tool output\n'.repeat(20_000)}${finalResponse}`,
    },
    { ref: 'final-response', content: finalResponse },
  ];
  const criteria: SemanticReviewCriterion[] = [
    {
      criterionId: 'c-1',
      criterion: 'The final response is consistent with durable state.',
      evidenceRefs: ['transcript', 'final-response'],
      task: 'judge-evidence',
    },
  ];
  const validated = validateSemanticJudgeOutput(
    {
      decisions: [
        {
          criterionId: 'c-1',
          status: 'passed',
          evidence: [{ ref: 'final-response', excerpt: finalResponse }],
          rationale: 'the complete untruncated final response directly supports the decision',
        },
      ],
    },
    criteria,
    evidence,
  );
  assert.deepEqual(validated.errors, []);
});

test('rationale stays byte-bounded and truncated rationales are rejected', () => {
  const evidence = [{ ref: 'transcript', content: 'state: ok' }];
  const withRationale = (rationale: string) => ({
    decisions: [
      {
        criterionId: 'c-1',
        status: 'passed',
        evidence: [{ ref: 'transcript', excerpt: 'state: ok' }],
        rationale,
      },
    ],
  });
  const ok = validateSemanticJudgeOutput(
    withRationale('汉'.repeat(600)),
    criteriaFor('transcript'),
    evidence,
  );
  assert.deepEqual(ok.errors, []);
  const oversized = validateSemanticJudgeOutput(
    withRationale('汉'.repeat(700)),
    criteriaFor('transcript'),
    evidence,
  );
  assert.ok(oversized.errors.some((error) => error.includes('invalid rationale')));
});
