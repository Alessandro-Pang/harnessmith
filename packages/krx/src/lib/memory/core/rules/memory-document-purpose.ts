type DocumentPurposeDiagnosticCode =
  | 'invalid-purpose-schema'
  | 'missing-purpose'
  | 'invalid-purpose'
  | 'generic-title'
  | 'generic-description'
  | 'purpose-title-mismatch'
  | 'description-title-mismatch';

export interface DocumentPurposeDiagnostic {
  code: DocumentPurposeDiagnosticCode;
  severity: 'error' | 'warning';
}

const genericLabels = new Set([
  '相关内容',
  '任务信息',
  '相关信息',
  '其他内容',
  'related content',
  'task information',
  'related information',
  'miscellaneous',
  'notes',
]);

// Typed writers always emit document-purpose metadata; these document types
// must carry it, while ordinary notes keep the advisory-only checks.
const purposeRequiredTypes = new Set([
  'user-input',
  'session-handoff',
  'analytical-finding',
  'operational-experience',
]);

function normalizeDocumentPurpose(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('und');
}

function isGeneric(value: unknown): boolean {
  return typeof value === 'string' && genericLabels.has(normalizeDocumentPurpose(value));
}

function validPurpose(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 200 &&
    !/[\r\n]/.test(value)
  );
}

export function validateDocumentPurpose(
  metadata: Map<string, unknown>,
): DocumentPurposeDiagnostic[] {
  const diagnostics: DocumentPurposeDiagnostic[] = [];
  const schemaVersion = metadata.get('document-purpose-schema-version');
  const strict =
    schemaVersion !== undefined || purposeRequiredTypes.has(String(metadata.get('type')));
  const title = metadata.get('title');
  const description = metadata.get('description');
  const purpose = metadata.get('document-purpose');
  if (strict && schemaVersion !== 1) {
    diagnostics.push({ code: 'invalid-purpose-schema', severity: 'error' });
  }
  if (strict && purpose === undefined) {
    diagnostics.push({ code: 'missing-purpose', severity: 'error' });
  } else if (purpose !== undefined && !validPurpose(purpose)) {
    diagnostics.push({ code: 'invalid-purpose', severity: 'error' });
  }
  if (isGeneric(title)) {
    diagnostics.push({ code: 'generic-title', severity: strict ? 'error' : 'warning' });
  }
  if (isGeneric(description)) {
    diagnostics.push({ code: 'generic-description', severity: strict ? 'error' : 'warning' });
  }
  if (
    validPurpose(purpose) &&
    typeof title === 'string' &&
    normalizeDocumentPurpose(purpose) !== normalizeDocumentPurpose(title)
  ) {
    diagnostics.push({ code: 'purpose-title-mismatch', severity: 'error' });
  }
  if (
    strict &&
    typeof title === 'string' &&
    typeof description === 'string' &&
    !normalizeDocumentPurpose(description).includes(normalizeDocumentPurpose(title))
  ) {
    diagnostics.push({ code: 'description-title-mismatch', severity: 'error' });
  }
  return diagnostics;
}
