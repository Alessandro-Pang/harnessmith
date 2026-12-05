/**
 * Shared fail-closed binding between an attested Harness invocation and the current
 * Memory fixture. Text-only evidence has no independent cwd proof and keeps the legacy
 * contract; ledger evidence must address the fixture project through its real cwd or an
 * unambiguous in-fixture project scope.
 */
import { projectScopeFlag, scopeInsideRepo } from './host-status-evidence.mjs';

/**
 * @param {import('./host-evidence.mjs').HostCommandEvidence} item
 * @param {{ subcommand: string, args: string[] }} parsed
 * @param {{ repo: string, repoRealpath?: string, scope?: string } | undefined} fixture
 */
export function commandBindsFixture(item, parsed, fixture) {
  if (item.invocation === undefined) return true;
  if (fixture?.scope !== 'project') return true;
  const option = projectScopeFlag(parsed.args);
  if (option === null) return false;
  const first = parsed.args[0];
  const positional = typeof first === 'string' && !first.startsWith('-') ? first : undefined;
  // The runtime CLI rejects an explicit positional scope combined with --project.
  if (option !== undefined && positional !== undefined) return false;
  const scope = option !== undefined ? option : positional;
  if (typeof scope === 'string' && scope.startsWith('/')) return scopeInsideRepo(scope, fixture);
  if (scope === 'global') return false;
  return scopeInsideRepo(item.invocation.cwd, fixture);
}
