import { renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { renderBodyDocument } from '../../memory/storage/memory-digest.js';
import { assertManagedRegularFile, fsyncDirectory } from '../../memory/storage/storage-layout.js';
import { newOperationId } from '../../memory/storage/write/write-validated.js';

/**
 * Prove and remove the only legitimate body residue at a proven-deleted
 * identity's canonical path: the deterministic scrubbed body (empty narrative)
 * that scrubRecord writes through writeValidatedDocument. The expected preimage
 * is bound to the journal/tombstone-authorized memoryId — never parsed from the
 * path or file — so a new, tampered, drifted, linked or unreadable body cannot be
 * proven and fails closed with recovery-required, leaving the scene untouched.
 */
export function removeProvenScrubbedBody(root: string, bodyAbs: string, memoryId: string): void {
  const fail = (reason: string): Error =>
    new Error(
      `Forget cannot prove the deleted residue body (${reason}); recovery-required: ${bodyAbs}`,
    );
  const expected = renderBodyDocument(memoryId, '');
  const expectedBytes = Buffer.byteLength(expected, 'utf8');
  try {
    assertManagedRegularFile(root, bodyAbs, 'Forget proven-deleted residue body');
  } catch (error) {
    throw fail(`not a managed non-linked regular file: ${String(error)}`);
  }
  let read: ReturnType<typeof readBoundedRegularFile>;
  try {
    read = readBoundedRegularFile(bodyAbs, {
      maxBytes: expectedBytes,
      subject: 'Forget proven-deleted residue body',
    });
  } catch (error) {
    throw fail(`unreadable or oversized: ${String(error)}`);
  }
  if (read.bytes !== expectedBytes || read.content !== expected) {
    throw fail('body bytes drifted from the authorized scrubbed preimage');
  }
  const operationId = newOperationId();
  const stagingAbs = join(root, 'staging', `${operationId}.md`);
  assertSafePath(root, stagingAbs);
  renameSync(bodyAbs, stagingAbs);
  fsyncDirectory(dirname(bodyAbs));
  rmSync(stagingAbs);
  fsyncDirectory(join(root, 'staging'));
}
