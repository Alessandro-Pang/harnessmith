import type { Runtime } from '../../../types.js';
import type { SqliteConnection } from '../../memory/storage/driver/contracts.js';
import { validSyncDigest } from '../sync/sync-contract.js';
import {
  controlIdFor,
  isProfileControlIdentity,
  readDeletionControl,
} from '../sync/sync-controls.js';
import { cleanProvenDeletedResidue } from './forget-apply-write.js';
import { type ForgetJournal, type ForgetJournalTarget, targetIdentity } from './forget-journal.js';
import type { ForgetPlan } from './forget-plan.js';
import { enumerateLocalCopies } from './forget-plan-artifacts.js';

/** Pending crash replay reconciliation (design §4.6). Kept separate from apply
 * so the authorization/proof/cleanup boundary stays auditable and bounded. */

export function conflictError(conflicts: Array<{ path: string; reasonCode: string }>): Error {
  return new Error(
    `Forget has conflicts: ${conflicts
      .map((conflict) => `${conflict.path} (${conflict.reasonCode})`)
      .join(', ')}`,
  );
}

/**
 * Prove a found=false replay target was really deleted by this proposal: the
 * durable journal authorizes the identity and a matching non-body tombstone
 * (namespace/key + deleted digest + proposalId + controlId) must exist. Any
 * mismatch or missing evidence fails closed; the target set is never expanded.
 */
function proveAuthorizedDeletion(
  db: SqliteConnection,
  authorization: ForgetJournalTarget,
  proposalId: string,
): void {
  const fail = (reason: string): Error =>
    new Error(
      `Forget replay cannot prove authorized deletion (${reason}); recovery-required: ${authorization.key}`,
    );
  if (!validSyncDigest(authorization.contentDigest)) throw fail('missing authorized digest');
  if (authorization.kind === 'profile') {
    const profileKey = authorization.profileKey;
    if (!profileKey) throw fail('missing profile key');
    const row = readDeletionControl(db, 'global', profileKey);
    if (
      !row ||
      !isProfileControlIdentity(row.typed_identity) ||
      row.content_digest !== authorization.contentDigest ||
      row.proposal_id !== proposalId ||
      row.control_id !==
        controlIdFor({
          namespace: 'global',
          memoryId: profileKey,
          contentDigest: authorization.contentDigest,
        })
    ) {
      throw fail('profile tombstone mismatch');
    }
    return;
  }
  const namespace = authorization.namespace;
  const memoryId = authorization.memoryId;
  if (!namespace || !memoryId) throw fail('missing record identity');
  const row = readDeletionControl(db, namespace, memoryId);
  if (
    !row ||
    isProfileControlIdentity(row.typed_identity) ||
    row.content_digest !== authorization.contentDigest ||
    row.proposal_id !== proposalId ||
    row.control_id !==
      controlIdFor({ namespace, memoryId, contentDigest: authorization.contentDigest })
  ) {
    throw fail('record tombstone mismatch');
  }
}

/**
 * Reconcile a pending crash replay against the durable journal: still-present
 * targets must match the authorized digest; a target deleted before its progress
 * became durable is proven by a matching tombstone and its canonical key adopted
 * into cleanup/result. Returns the prior journal extended with proven-deleted
 * keys. Fails closed on unauthorized targets, drifted content, unprovable
 * deletion or residue that cannot be verified.
 */
export function prepareCrashReplay(
  runtime: Runtime,
  plan: ForgetPlan,
  root: string,
  db: SqliteConnection,
  now: string,
  proposalId: string,
  journal: ForgetJournal,
): ForgetJournal {
  const authorized = new Map(journal.targets.map((target) => [target.key, target]));
  const authorizedByIdentity = new Map(
    journal.targets.map((target) => [targetIdentity(target), target]),
  );
  const provenDeleted: ForgetJournalTarget[] = [];
  let canonicalKeysChanged = false;
  for (const target of plan.targets) {
    if (target.found) {
      const authorization = authorized.get(target.key);
      if (!authorization) {
        throw new Error('Forget replay target is not authorized by the journal; recovery-required');
      }
      if (target.contentDigest !== authorization.contentDigest) {
        throw new Error(
          'Forget replay target content drifted after authorization; recovery-required',
        );
      }
      continue;
    }
    const authorization = authorizedByIdentity.get(targetIdentity(target));
    if (!authorization) {
      throw new Error('Forget replay target is not authorized by the journal; recovery-required');
    }
    proveAuthorizedDeletion(db, authorization, proposalId);
    provenDeleted.push(authorization);
    if (target.key !== authorization.key) canonicalKeysChanged = true;
    target.key = authorization.key;
    target.namespace = authorization.namespace;
    target.contentDigest = authorization.contentDigest;
  }
  // A deleted global record replans without its row namespace; re-enumerate
  // local copies with the canonical keys so staging/fetch copies carrying the
  // authorized identity are cleaned and zero residue stays provable.
  if (canonicalKeysChanged) {
    enumerateLocalCopies(
      runtime,
      new Set(plan.targets.map((target) => target.key)),
      plan.artifacts,
      plan.conflicts,
    );
    plan.artifacts.bundles = [...new Set(plan.artifacts.bundles)];
    plan.artifacts.restoreJournals = [...new Set(plan.artifacts.restoreJournals)];
  }
  const blocking = plan.conflicts.filter((conflict) => conflict.reasonCode === 'recovery-required');
  if (blocking.length > 0) throw conflictError(blocking);
  for (const authorization of provenDeleted) {
    if (authorization.kind === 'record' && authorization.namespace && authorization.memoryId) {
      cleanProvenDeletedResidue(
        root,
        db,
        runtime,
        authorization.namespace,
        authorization.memoryId,
        now,
      );
    }
  }
  return {
    ...journal,
    forgottenKeys: [...new Set([...journal.forgottenKeys, ...provenDeleted.map((t) => t.key)])],
  };
}
