/**
 * Single owner of the human-readable installation state catalog. `status --explain` reports
 * the full catalog; `setup` projects only the keys its preview can observe.
 */
export const stateDefinitions = {
  managed: 'Every recorded output exists and matches its recorded checksum.',
  modified: 'At least one managed output differs from its recorded checksum.',
  unmanaged: 'A planned destination exists without a matching Harnessmith installation record.',
  partial: 'An installation record exists, but at least one recorded output is missing.',
  missing: 'No installation record or planned destination exists.',
  unsupported: 'No Adapter contract exists; stop before resolving or writing paths.',
  'host-dependent': 'Host-owned configuration and behavior require evidence from that Host.',
} as const;
