import { describe, expect, test } from 'vitest';
import { seedStorageFinding, syncFixture } from '../../../../__tests__/helpers/backup-sync.js';
import { planForget } from '../forget-plan.js';

/**
 * WP7 review item 14: tombstones keep the contentDigest of the forgotten
 * record. For low-entropy bodies an attacker can dictionary-match candidate
 * bodies against that digest; the plan must disclose this residual risk.
 */
describe('forget digest dictionary disclosure', () => {
  test('plan discloses low-entropy body digest dictionary matching', () => {
    const { runtime, sourceRoot } = syncFixture();
    seedStorageFinding(runtime, sourceRoot, {}, '# 结论\n\nyes\n');
    const plan = planForget(runtime, sourceRoot, { memoryIds: [] });
    const disclosure = plan.unerasable.find((entry) => /字典|dictionary/i.test(entry));
    expect(disclosure).toBeDefined();
    expect(disclosure).toMatch(/digest/i);
    expect(disclosure).toMatch(/低熵|low-entropy/i);
  });
});
