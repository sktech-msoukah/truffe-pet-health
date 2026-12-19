// Current legal versions (plan D11, AP-04): highest sequence of LEGAL#terms / LEGAL#privacy in the user's language,
// cached 60 s per container. When nothing is published yet, the baseline sequence 1 is recorded and a warning logged
// (cross-slice contract with 002, data-model.md section 4) [FR-003].
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { Lang, LegalDocType } from '@truffe-pet-health/shared/model/keys';
import { pk } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';

export const LEGAL_CACHE_TTL_MS = 60_000;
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

const cache = new Map<string, { at: number; value: LegalVersionRef }>();

export const clearLegalVersionCache = (): void => cache.clear();

const fetchCurrent = async (type: SignUpLegalType, lang: Lang): Promise<LegalVersionRef> => {
  const out = await getDocClient().send(
    new QueryCommand({
      TableName: mainTableName(),
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :lang)',
      ExpressionAttributeValues: { ':pk': pk.legal(type), ':lang': `${lang}#` },
      ScanIndexForward: false,
      Limit: 1,
    }),
  );
  const item = out.Items?.[0] as { seq?: unknown; versionLabel?: unknown } | undefined;
  const seq = item?.seq;
  if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1) {
    logger.warn('LEGAL_VERSION_BASELINE', { docType: type, lang, seq: BASELINE_SEQ });
    return { seq: BASELINE_SEQ, versionLabel: String(BASELINE_SEQ), lang };
  }
  const label = item?.versionLabel;
  return { seq, versionLabel: typeof label === 'string' ? label : String(seq), lang };
};

/** Current version of one document type in `lang` (60-s cache). */
export const getCurrentLegalVersion = async (
  type: SignUpLegalType,
  lang: Lang,
  now: number = Date.now(),
): Promise<LegalVersionRef> => {
  const cacheKey = `${type}#${lang}`;
  const hit = cache.get(cacheKey);
  if (hit && now - hit.at < LEGAL_CACHE_TTL_MS) return hit.value;
  const value = await fetchCurrent(type, lang);
  cache.set(cacheKey, { at: now, value });
  return value;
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
