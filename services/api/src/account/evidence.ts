// Deletion evidence (data-model 2.7, CL-12) [FR-027] [NFR-014]: the only trace of a deleted account, keyed by
// a pseudonym (HMAC of the sub with the HKDF subkey `deletion-evidence`). TTL 3 years.
import {
  keys,
  gsi2,
  TTL_SECONDS,
  ttlFrom,
  type PrimaryKey,
} from '@truffe-pet-health/shared/model/keys';
import { deletionEvidenceHmac } from '../platform/secrets.ts';

export type DeletionTrigger = 'user' | 'support' | 'inactivity';

export interface EvidenceInput {
  sub: string;
  trigger: DeletionTrigger;
  deletionId: string;
  requestedAt: Date;
  /** HMAC of the sub; computed when absent. */
  hmac?: string;
}

/** Pseudonymous id of the account (`DELETION#<hmac>`); stable per sub, different for a re-sign-up. */
export const deletionPseudoId = (sub: string): Promise<string> => deletionEvidenceHmac(sub);

export const evidenceKey = (hmac: string): PrimaryKey => keys.deletionEvidence(hmac);

/** The `requested` phase item: carries `pendingSub` and the sparse `PURGEPENDING` index entry until completion. */
export async function buildEvidenceItem(input: EvidenceInput): Promise<Record<string, unknown>> {
  const hmac = input.hmac ?? (await deletionPseudoId(input.sub));
  const requestedAt = input.requestedAt.toISOString();
  return {
    ...evidenceKey(hmac),
    ...gsi2.purgePending(requestedAt, hmac),
    entityType: 'DeletionEvidence',
    requestedAt,
    trigger: input.trigger,
    deletionId: input.deletionId,
    pendingSub: input.sub,
    expiresAt: ttlFrom(input.requestedAt, TTL_SECONDS.deletionEvidence),
  };
}
