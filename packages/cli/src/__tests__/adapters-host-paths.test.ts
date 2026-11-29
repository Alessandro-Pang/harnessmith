import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { elementAt } from '../../../krx/src/__tests__/helpers/harness.js';
import { defaultAgentNames } from '../adapters/adapter-registry.js';
import { createAdapter } from '../adapters/adapters.js';
import type { AgentName } from '../shared/scope-types.js';

const repositoryRoot = join(import.meta.dirname, '..', '..', '..', '..');

interface ClassificationEntry {
  id: string;
  eligible: boolean;
  default: boolean;
  globalAgentsPath: string | null;
  alternateGlobalAgentsPaths?: string[];
}

function auditedDefaults(): ClassificationEntry[] {
  const data = JSON.parse(
    readFileSync(
      join(
        repositoryRoot,
        'packages/evaluation/catalog/hosts/host-registry-classification.v1.json',
      ),
      'utf8',
    ),
  ) as { entries: ClassificationEntry[]; extensions: ClassificationEntry[] };
  return [...data.entries.filter((entry) => entry.eligible), ...data.extensions];
}

/** Split `${VAR:-~/rel}/suffix` and `~/rel` contract templates into their parts. */
function parseContractPath(template: string): { env?: string; rel: string; suffix: string } {
  const envMatch = template.match(/^\$\{([A-Z_]+):-(~\/[^}]+)\}(.*)$/);
  if (envMatch) {
    return {
      env: envMatch[1] as string,
      rel: (envMatch[2] as string).slice(2),
      suffix: envMatch[3] as string,
    };
  }
  assert.ok(template.startsWith('~/'), `unsupported contract template: ${template}`);
  const slash = template.indexOf('/', 2);
  return { rel: template.slice(2, slash), suffix: template.slice(slash) };
}

function fixture(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return { root, canonicalRoot: realpathSync.native(root) };
}

const defaults = auditedDefaults();

test('the audited default set covers exactly the 48 public default adapters', () => {
  assert.deepEqual(
    defaults.map((entry) => entry.id),
    [...defaultAgentNames],
  );
});

for (const entry of defaults) {
  const name = entry.id as AgentName;
  const contract = entry.globalAgentsPath;
  assert.ok(contract, `${name} must declare a global AGENTS.md contract`);
  const { env, rel, suffix } = parseContractPath(contract);

  test(`host path ${name}: default global AGENTS.md matches the frozen contract`, () => {
    const { root, canonicalRoot } = fixture(`kyrbis-host-path-${name}-`);
    const adapter = createAdapter(name, { env: { HOME: root } });
    assert.equal(adapter.instructions.length, 1);
    assert.equal(elementAt(adapter.instructions, 0).path, join(canonicalRoot, rel, suffix));
    // Alternate/compat paths are host read targets, never additional managed writes.
    assert.deepEqual(
      adapter.outputs.map(({ path }) => path),
      [join(canonicalRoot, rel, suffix)],
    );
  });

  if (env) {
    test(`host path ${name}: ${env} overrides the home with \${${env}:-default} semantics`, () => {
      const { root, canonicalRoot } = fixture(`kyrbis-host-env-${name}-`);
      const configured = join(root, 'custom-home');
      const adapter = createAdapter(name, {
        env: { HOME: root, [env]: configured },
      });
      assert.equal(
        elementAt(adapter.instructions, 0).path,
        join(canonicalRoot, 'custom-home', suffix),
      );

      const empty = createAdapter(name, { env: { HOME: root, [env]: '   ' } });
      assert.equal(elementAt(empty.instructions, 0).path, join(canonicalRoot, rel, suffix));
    });
  }
}
