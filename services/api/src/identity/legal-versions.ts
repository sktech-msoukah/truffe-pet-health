// Current legal versions (ADR-0018, plan D1): read from the bundled manifest, no DynamoDB read and no cache.
// Interface unchanged since 001 D11 [FR-003] [FR-029].
import type { Lang } from '@truffe-pet-health/shared/model/keys';
import { currentVersion } from '@truffe-pet-health/shared/legal/resolve';
import type { LegalDocType } from '@truffe-pet-health/shared/legal/manifest';

export const BASELINE_SEQ = 1;

export type SignUpLegalType = Extract<LegalDocType, 'terms' | 'privacy'>;

export interface LegalVersionRef {
  seq: number;
  versionLabel: string;
  lang: Lang;
}

export interface CurrentLegalVersions {
  terms: LegalVersionRef;
  privacy: LegalVersionRef;
}

/** Kept for the 001 tests; the manifest needs no cache. */
export const clearLegalVersionCache = (): void => undefined;

/** Current version of one document type (baseline seq 1 when none is effective yet). */
export const getCurrentLegalVersion = (
  type: SignUpLegalType,
  lang: Lang,
  now: number = Date.now(),
): Promise<LegalVersionRef> => {
  const entry = currentVersion(type, new Date(now));
  return Promise.resolve({
    seq: entry?.seq ?? BASELINE_SEQ,
    versionLabel: entry?.versionLabel ?? String(BASELINE_SEQ),
    lang,
  });
};

/** Terms and privacy versions to record for a sign-up in `lang`. */
export const getCurrentLegalVersions = async (
  lang: Lang,
  now: number = Date.now(),
): Promise<CurrentLegalVersions> => {
  const [terms, privacy] = await Promise.all([
    getCurrentLegalVersion('terms', lang, now),
    getCurrentLegalVersion('privacy', lang, now),
  ]);
  return { terms, privacy };
};
