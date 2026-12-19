// Wires the default rate-limit dependencies (DocumentClient, main table, HMAC subject hashing) [NFR-011].
// The identity handler and the custom-message trigger call `initRateLimitDeps()` once at module load.
import { getDocClient, mainTableName } from './ddb.ts';
import { setDefaultRateLimitDeps, type RateLimitKey } from './middleware/rate-limit.ts';
import { ipPrefix, normaliseEmail, subjectHash as hmacSubject } from './secrets.ts';

/** Normalises the raw subject by key kind, then hashes it with the `rate-subject` subkey. */
export const rateLimitSubjectHash = async (key: RateLimitKey, raw: string): Promise<string> => {
  const normalised = key === 'ip' ? ipPrefix(raw) : key === 'email' ? normaliseEmail(raw) : raw;
  return hmacSubject('rate-subject', normalised);
};

let initialised = false;

/** Idempotent: registers the default rate-limit dependencies once per execution environment. */
export const initRateLimitDeps = (): void => {
  if (initialised) return;
  setDefaultRateLimitDeps(() => ({
    client: getDocClient(),
    tableName: mainTableName(),
    subjectHash: rateLimitSubjectHash,
  }));
  initialised = true;
};
