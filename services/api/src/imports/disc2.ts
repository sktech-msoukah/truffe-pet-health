// DISC-2 acknowledgement check of `api-imports` [US-044] [FR-124] (spec CL-03, plan D15, data-model 007-O).
// `PROFILE.consents.disc2.seq` is read strongly consistent on every call and a refusal is never cached.
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { currentVersion } from '@truffe-pet-health/shared/legal/resolve';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { AcknowledgementRequiredError } from '../platform/errors.ts';

/**
 * Passes when the caller acknowledged the current DISC-2 seq, else throws 409 `ACKNOWLEDGEMENT_REQUIRED`
 * with `details { docType: 'disc2', seq }` (seq = the version to accept). Returns the accepted seq.
 */
export const requireDisc2 = async (sub: string, now: Date = new Date()): Promise<number> => {
  const required = currentVersion('disc2', now)?.seq ?? 1;
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.userProfile(sub),
      ConsistentRead: true,
      ProjectionExpression: '#c.#d',
      ExpressionAttributeNames: { '#c': 'consents', '#d': 'disc2' },
    }),
  );
  const consents = out.Item?.consents as { disc2?: { seq?: unknown } } | undefined;
  const accepted = consents?.disc2?.seq;
  if (typeof accepted !== 'number' || accepted < required) {
    throw new AcknowledgementRequiredError({ details: { docType: 'disc2', seq: required } });
  }
  return accepted;
};
