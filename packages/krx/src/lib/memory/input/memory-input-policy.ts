type InputMode = 'verbatim' | 'summary';
const inputPurposeValues = [
  'constraint',
  'acceptance',
  'source',
  'risk-decision',
  'explicit-retain',
] as const;
type InputPurpose = (typeof inputPurposeValues)[number];
export const inputRetentionValues = ['workstream', 'durable'] as const;
type InputRetention = (typeof inputRetentionValues)[number];

export interface InputOptions {
  title: string;
  content?: string;
  contentFile?: string;
  source: 'chat' | 'file' | 'meeting' | 'link' | 'other';
  mode?: InputMode;
  purpose?: InputPurpose;
  retention?: InputRetention;
  workstream?: string;
  scope?: string[];
  sourceRefs?: string[];
  json?: boolean;
}

export interface ResolvedInputPolicy {
  mode: InputMode;
  purpose: InputPurpose;
  retention: InputRetention;
  workstream?: string;
}

const inputModes = new Set<InputMode>(['verbatim', 'summary']);
export const inputPurposes = new Set<string>(inputPurposeValues);
export const inputRetentions = new Set<string>(inputRetentionValues);

function singleLine(value: string | undefined, subject: string): string | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim();
  if (!normalized || /[\r\n]/.test(normalized)) {
    throw new Error(`${subject} must be a non-empty single line`);
  }
  return normalized;
}

export function resolveInputPolicy(options: InputOptions): ResolvedInputPolicy {
  const mode = options.mode ?? 'verbatim';
  const purpose = options.purpose ?? 'explicit-retain';
  const retention = options.retention ?? 'durable';
  if (!inputModes.has(mode)) {
    throw new Error('Input mode is required and must be verbatim or summary');
  }
  if (!inputPurposes.has(purpose)) {
    throw new Error(
      'Input purpose is required and must be constraint, acceptance, source, risk-decision, or explicit-retain',
    );
  }
  if (!inputRetentions.has(retention)) {
    throw new Error('Input retention is required and must be workstream or durable');
  }
  const workstream = singleLine(options.workstream, 'Input workstream');
  if (retention === 'workstream' && !workstream) {
    throw new Error('Input workstream is required for workstream retention');
  }
  if (retention === 'durable' && workstream !== undefined) {
    throw new Error('Durable input must not declare a workstream');
  }
  return { mode, purpose, retention, ...(workstream === undefined ? {} : { workstream }) };
}
