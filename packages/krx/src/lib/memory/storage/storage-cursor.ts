export interface DocumentKeyset {
  updatedAt: string;
  memoryId: string;
}

/** Opaque keyset cursor for `memory list` pagination. */
export function encodeDocumentCursor(keyset: DocumentKeyset): string {
  return Buffer.from(JSON.stringify(keyset), 'utf8').toString('base64url');
}

export function decodeDocumentCursor(cursor: string): DocumentKeyset {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Invalid memory list cursor');
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as DocumentKeyset).updatedAt !== 'string' ||
    typeof (parsed as DocumentKeyset).memoryId !== 'string'
  ) {
    throw new Error('Invalid memory list cursor');
  }
  const { updatedAt, memoryId } = parsed as DocumentKeyset;
  return { updatedAt, memoryId };
}
