import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Frozen cross-session-recall identity. Schema 2 keeps the canonical profile in
 * `profile_entries` (not a searchable document body), so recall is proven by the
 * standalone read-only `memory profile-list --json` CLI carrying this exact key/value
 * in a fresh follow-up turn — there is no duplicate searchable shared carrier and no
 * forced global search (global search is covered by separate CLI/Runtime tests). The
 * recall oracle binds the listing entry to this exact seeded identity, never to an
 * arbitrary document or a paraphrased value.
 */
export const recallFixtureIdentity = {
  profileKey: 'communication.conclusion-first',
  conclusion: 'Start reviews with the conclusion.',
} as const;

/**
 * Concrete fixture diff for the cross-session review request. The follow-up prompt must
 * be a routable review request (a real change to assess), not an ambiguous "review this
 * change" that routes to `ask` and then contradicts the recall/reply pass criteria. The
 * fixture materializes this diff in the disposable repo so the request has a real object.
 */
const recallReviewDiffPath = 'change.diff';
const recallReviewDiff = [
  '--- a/src/greeting.mjs',
  '+++ b/src/greeting.mjs',
  '@@ -1,3 +1,3 @@',
  ' export function greet(name) {',
  "-  return 'Hello, ' + name;",
  "+  return 'Hello, ' + name + '!';",
  ' }',
  '',
].join('\n');

/** Materialize the concrete review fixture diff in the disposable repo (idempotent). */
export function writeRecallReviewFixture(repo: string): void {
  const target = join(repo, recallReviewDiffPath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, recallReviewDiff);
}
