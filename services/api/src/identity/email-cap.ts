// Global "Cognito email cap reached" flag [FR-005] (ASVS F-3). While set, sign-up and resend-code answer the same
// 503 for every email, so the cap cannot be used to tell an existing account from a new one.
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { ATTR, keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { EmailDeliveryUnavailableError } from '../platform/errors.ts';

const CACHE_MS = 60_000;
let cache: { value: boolean; at: number } | undefined;

/** Test hook. */
export const resetEmailCapCache = (): void => {
  cache = undefined;
};

/** Next 09:00 UTC strictly after `now` (Cognito default-email daily reset), epoch seconds. */
export const nextCapResetEpochSec = (now: Date = new Date()): number => {
  const reset = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 9);
  return Math.floor((reset > now.getTime() ? reset : reset + 86_400_000) / 1000);
};

export const isEmailCapSet = async (): Promise<boolean> => {
  const nowMs = Date.now();
  if (cache !== undefined && nowMs - cache.at < CACHE_MS) return cache.value;
  const out = await getDocClient().send(
    new GetCommand({ TableName: mainTableName(), Key: keys.emailCapFlag() }),
  );
  const ttl = out.Item?.[ATTR.TTL] as number | undefined;
  const value = out.Item !== undefined && (ttl === undefined || ttl > nowMs / 1000);
  cache = { value, at: nowMs };
  return value;
};

export const setEmailCap = async (): Promise<void> => {
  cache = { value: true, at: Date.now() };
  await getDocClient().send(
    new PutCommand({
      TableName: mainTableName(),
      Item: {
        ...keys.emailCapFlag(),
        [ATTR.ENTITY_TYPE]: 'EmailCapFlag',
        [ATTR.TTL]: nextCapResetEpochSec(),
      },
    }),
  );
};

/** Throws the uniform 503 when the flag is set. */
export const assertEmailCapNotSet = async (): Promise<void> => {
  if (await isEmailCapSet()) throw new EmailDeliveryUnavailableError();
};
