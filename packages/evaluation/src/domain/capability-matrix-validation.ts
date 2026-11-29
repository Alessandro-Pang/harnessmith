import { existsSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import type {
  Capability,
  CapabilityEvidence,
  CapabilityStatus,
  HostEvidenceRef,
  VerificationLayer,
} from './capabilities.js';
import type { CapabilityMatrixContext } from './capability-matrix-context.js';

const DETERMINISTIC_LAYERS: readonly VerificationLayer[] = [
  'static',
  'deterministic',
  'trajectory',
];
const COVERED_STATUSES: readonly CapabilityStatus[] = [
  'covered-deterministic',
  'covered-host',
  'covered-semantic',
  'not-host-required',
];
const REASON_REQUIRED_STATUSES: readonly CapabilityStatus[] = [
  'not-host-required',
  'unsupported',
  'missing',
  'inconclusive',
];

function pathIssues(root: string, id: string, kind: string, paths: string[]): string[] {
  return paths.flatMap((path) => {
    if (
      path.startsWith('/') ||
      path.startsWith('\\\\') ||
      /^[A-Za-z]:/u.test(path) ||
      path.split(/[\\/]/u).includes('..')
    ) {
      return [`capability ${id} references unsafe ${kind} path: ${path}`];
    }
    const target = resolve(root, path);
    return target.startsWith(`${resolve(root)}${sep}`) && existsSync(target)
      ? []
      : [`capability ${id} references missing ${kind} path: ${path}`];
  });
}

function hasRecord(ref: HostEvidenceRef): boolean {
  return Boolean(ref.recordRef && ref.recordSha256);
}

function layerSatisfied(layer: VerificationLayer, evidence: CapabilityEvidence): boolean {
  if (DETERMINISTIC_LAYERS.includes(layer)) return evidence.deterministic.length > 0;
  if (layer === 'host') return evidence.host.some(hasRecord);
  return evidence.semantic.some((ref) => ref.state === 'available');
}

export function evidenceIssues(capability: Capability, context: CapabilityMatrixContext): string[] {
  const id = capability.capabilityId;
  const { evidence } = capability;
  const issues = [
    ...pathIssues(context.root, id, 'implementation', capability.implementationPaths),
    ...pathIssues(context.root, id, 'dependency', capability.dependencyPaths),
    ...pathIssues(context.root, id, 'deterministic evidence', evidence.deterministic),
  ];
  for (const ref of evidence.host) {
    if (!context.caseIds.has(ref.caseId))
      issues.push(`capability ${id} references unknown catalog case: ${ref.caseId}`);
    if (Boolean(ref.recordRef) !== Boolean(ref.recordSha256))
      issues.push(
        `capability ${id} host evidence ${ref.caseId} must pair recordRef with recordSha256`,
      );
  }
  for (const ref of evidence.semantic) {
    if (ref.state === 'available')
      issues.push(...pathIssues(context.root, id, 'semantic evidence', [ref.ref]));
  }
  return issues;
}

export function statusIssues(capability: Capability): string[] {
  const id = capability.capabilityId;
  const { status, evidence, requiredLayers } = capability;
  const issues: string[] = [];
  if (REASON_REQUIRED_STATUSES.includes(status) && !capability.statusReason)
    issues.push(`capability ${id} status ${status} requires a statusReason`);
  if (status === 'unsupported') {
    if (
      evidence.deterministic.length > 0 ||
      evidence.host.length > 0 ||
      evidence.semantic.length > 0 ||
      capability.commands.length > 0
    )
      issues.push(`unsupported capability ${id} must not claim commands or evidence`);
    return issues;
  }
  if (status === 'not-host-required') {
    if (requiredLayers.includes('host'))
      issues.push(`not-host-required capability ${id} must not require the host layer`);
    if (evidence.deterministic.length === 0)
      issues.push(`not-host-required capability ${id} requires deterministic evidence`);
  }
  if (
    status === 'covered-deterministic' &&
    requiredLayers.some((layer) => !DETERMINISTIC_LAYERS.includes(layer))
  )
    issues.push(`covered-deterministic capability ${id} must not require host or semantic layers`);
  if (status === 'covered-host' && !evidence.host.some(hasRecord))
    issues.push(`covered-host capability ${id} requires an attested host run record`);
  if (status === 'covered-semantic' && !evidence.semantic.some((ref) => ref.state === 'available'))
    issues.push(`covered-semantic capability ${id} requires available semantic evidence`);
  if (COVERED_STATUSES.includes(status)) {
    for (const layer of requiredLayers) {
      if (!layerSatisfied(layer, evidence))
        issues.push(
          `capability ${id} claims ${status} but required layer ${layer} has no evidence`,
        );
    }
  }
  if (
    capability.policy.judge.mode === 'release-blocking' &&
    !evidence.semantic.some((ref) => ref.state === 'available')
  )
    issues.push(
      `capability ${id} declares a release-blocking judge without available semantic evidence`,
    );
  return issues;
}

export function referenceIssues(
  capability: Capability,
  context: CapabilityMatrixContext,
): string[] {
  const id = capability.capabilityId;
  const issues: string[] = [];
  for (const ruleId of capability.promptRuleIds) {
    if (!context.ruleIds.has(ruleId))
      issues.push(`capability ${id} references unknown prompt rule: ${ruleId}`);
  }
  for (const command of capability.commands) {
    const path = command.slice('krx '.length);
    if (!context.commandPaths.has(path))
      issues.push(`capability ${id} references unregistered runtime command: ${command}`);
  }
  for (const hostId of capability.policy.hosts.ids) {
    if (!context.hostIds.has(hostId))
      issues.push(`capability ${id} references unknown host: ${hostId}`);
  }
  return issues;
}
