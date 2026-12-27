// Resolver over the legal manifest (ADR-0018, CL-01 to CL-03) [FR-029] [FR-031] [FR-003].
import {
  ACCEPTABLE_DOC_TYPES,
  getManifest,
  type AcceptableDocType,
  type LegalDocType,
  type LegalManifestEntry,
} from './manifest.ts';

/**
 * Acceptable types that are NOT sign-in gates: `disc2` (AI processing notice, 007 CL-03/D15) is checked only by
 * `api-imports`, so it never appears in `pendingAcceptances` (FR-029 gate list stays terms, privacy, disc1).
 */
export const NON_GATE_DOC_TYPES: readonly AcceptableDocType[] = ['disc2'];

export interface PendingAcceptance {
  docType: AcceptableDocType;
  seq: number;
}

/** Recorded acceptance on `PROFILE.consents.<type>` (only `seq` is read here). */
export type ConsentsMap = Partial<Record<string, { seq?: number } | undefined>>;

const effective = (e: LegalManifestEntry, now: Date): boolean =>
  new Date(e.effectiveAt).getTime() <= now.getTime();

/** Highest `seq` with `effectiveAt <= now`, or undefined when none is effective yet. */
export function currentVersion(type: LegalDocType, now: Date): LegalManifestEntry | undefined {
  let best: LegalManifestEntry | undefined;
  for (const e of getManifest()) {
    if (e.docType === type && effective(e, now) && (best === undefined || e.seq > best.seq)) {
      best = e;
    }
  }
  return best;
}

/** Highest **material** `seq` with `effectiveAt <= now` (what the gate compares with), or undefined. */
export function requiredSeq(type: LegalDocType, now: Date): number | undefined {
  let best: number | undefined;
  for (const e of getManifest()) {
    if (
      e.docType === type &&
      e.material &&
      effective(e, now) &&
      (best === undefined || e.seq > best)
    ) {
      best = e.seq;
    }
  }
  return best;
}

/** True when `seq` is the current version of the type (CL-03: only the current seq can be accepted). */
export function isCurrent(type: LegalDocType, seq: number, now: Date): boolean {
  return currentVersion(type, now)?.seq === seq;
}

/**
 * Documents the user must accept: the accepted seq is below the required (material) one, or missing.
 * The listed `seq` is the current version, which is the one the user accepts (CL-03).
 */
export function pendingAcceptances(consents: ConsentsMap, now: Date): PendingAcceptance[] {
  const out: PendingAcceptance[] = [];
  for (const docType of ACCEPTABLE_DOC_TYPES) {
    if (NON_GATE_DOC_TYPES.includes(docType)) continue;
    const required = requiredSeq(docType, now);
    if (required === undefined) continue;
    const accepted = consents[docType]?.seq ?? 0;
    if (accepted < required) {
      out.push({ docType, seq: currentVersion(docType, now)?.seq ?? required });
    }
  }
  return out;
}
