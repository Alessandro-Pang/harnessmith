import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { supportedAgentNames } from '@kyrbis/cli/internal/adapter-registry';
import { createHarnessProgram } from '@kyrbis/krx/internal/cli';
import YAML from 'yaml';
import { repositoryRoot } from '../records/eval-fingerprint.js';
import { evaluationRegistry } from '../suites/registry/eval-suite-registry.js';

/** Real reference sources for the Capability Matrix: rules, catalog cases, hosts, commands. */
export type CapabilityMatrixContext = {
  root: string;
  ruleIds: ReadonlySet<string>;
  caseIds: ReadonlySet<string>;
  hostIds: ReadonlySet<string>;
  commandPaths: ReadonlySet<string>;
};

/** Every registered krx command path, derived from the live Commander registration contract. */
function registeredCommandPaths(): Set<string> {
  const { program } = createHarnessProgram();
  const paths = new Set<string>();
  const visit = (command: { commands: readonly unknown[] }, prefix: string[]): void => {
    for (const sub of command.commands as { name(): string; commands: readonly unknown[] }[]) {
      const path = [...prefix, sub.name()];
      paths.add(path.join(' '));
      visit(sub, path);
    }
  };
  visit(program, []);
  return paths;
}

export function loadCapabilityMatrixContext(
  root: string = repositoryRoot,
): CapabilityMatrixContext {
  const rules = YAML.parse(
    readFileSync(join(root, 'template/skills/krx-harness/docs/prompt-rules.yaml'), 'utf8'),
  ) as { rules: { id: string }[] };
  return {
    root,
    ruleIds: new Set(rules.rules.map((rule) => rule.id)),
    caseIds: new Set(evaluationRegistry().map((entry) => entry.id)),
    hostIds: new Set<string>(supportedAgentNames),
    commandPaths: registeredCommandPaths(),
  };
}
