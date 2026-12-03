import type { MemoryCandidate } from './memory-candidate-discovery.js';
import {
  conclusionFirstSignal,
  crossTaskSignal,
  durableProfileSignal,
  gotSignal,
  httpLibrarySignal,
  languageSignal,
  repeatedObservationSignal,
  reviewCriteriaObjectSignal,
  reviewSignal,
  standardSignal,
  withDigest,
} from './memory-discovery-signals.js';

/** Ordered, exclusive stable-dimension rules: first match wins, one registered key per signal. */
interface ProfileDiscoveryRule {
  key: string;
  evidence: 'explicit' | 'observed';
  confidence: 'high' | 'medium';
  reasonCode: MemoryCandidate['reasonCode'];
  match: (text: string) => boolean;
}

/**
 * Owner discrimination mapping: pure conclusion-first order precedes the broader
 * review standard, and repeated observation stays observed/medium so it can never
 * enter the canonical profile. A full review standard (conclusion + risks +
 * evidence) still maps to engineering.review-standard.
 */
const profileDiscoveryRules: ProfileDiscoveryRule[] = [
  {
    key: 'communication.conclusion-first',
    evidence: 'explicit',
    confidence: 'high',
    reasonCode: 'explicit-cross-task-conclusion-first',
    match: (text) =>
      crossTaskSignal.test(text) &&
      conclusionFirstSignal.test(text) &&
      !reviewCriteriaObjectSignal.test(text),
  },
  {
    key: 'engineering.review-standard',
    evidence: 'explicit',
    confidence: 'high',
    reasonCode: 'explicit-cross-task-standard',
    match: (text) =>
      reviewSignal.test(text) && standardSignal.test(text) && durableProfileSignal.test(text),
  },
  {
    key: 'communication.language',
    evidence: 'explicit',
    confidence: 'high',
    reasonCode: 'explicit-cross-task-language',
    match: (text) => crossTaskSignal.test(text) && languageSignal.test(text),
  },
  {
    key: 'engineering.library-preference',
    evidence: 'explicit',
    confidence: 'high',
    reasonCode: 'explicit-cross-task-library',
    match: (text) =>
      crossTaskSignal.test(text) && httpLibrarySignal.test(text) && gotSignal.test(text),
  },
  {
    key: 'communication.conclusion-first',
    evidence: 'observed',
    confidence: 'medium',
    reasonCode: 'repeated-observation',
    match: (text) =>
      !crossTaskSignal.test(text) &&
      repeatedObservationSignal.test(text) &&
      conclusionFirstSignal.test(text),
  },
];

/** Explicit cross-task preferences route to the global profile dimensions. */
export function discoverProfileCandidate(source: 'chat' | 'tool', text: string): MemoryCandidate[] {
  if (source !== 'chat') return [];
  for (const rule of profileDiscoveryRules) {
    if (!rule.match(text)) continue;
    return [
      withDigest({
        version: 1,
        kind: 'profile',
        key: rule.key,
        purpose: 'explicit-retain',
        retention: 'durable',
        evidence: rule.evidence,
        confidence: rule.confidence,
        text,
        source,
        namespace: 'global',
        reasonCode: rule.reasonCode,
      }),
    ];
  }
  return [];
}
