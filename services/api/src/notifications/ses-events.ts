// `ses-events` entry point (CL-22, plan D14) [US-039] [FR-105] [NFR-029]: reacts to the SES `Email Bounced` and
// `Email Complaint Received` events delivered by the EventBridge rule. A permanent bounce or a complaint sets
// `emailDeliveryStatus = suppressed` on the PROFILE of the user whose address matches (GSI2 `EMAIL#<emailHmac>`,
// KEYS_ONLY). Transient bounces, unknown addresses, foreign configuration sets and malformed events are ignored.
// The rule is a coarse filter, the configuration-set check here is the real one. An address is never logged:
// only counts. The role touches only `PROFILE` (enforced by the UpdateItem key built from the index result).
import { QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ATTR, gsi2, MAIN_INDEX } from '@truffe-pet-health/shared/model/keys';
import { z } from 'zod';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import { emailHmac, normaliseEmail } from '../platform/secrets.ts';

export const SES_CONFIGURATION_SET_TAG = 'ses:configuration-set';
export const BOUNCE_DETAIL_TYPE = 'Email Bounced';
export const COMPLAINT_DETAIL_TYPE = 'Email Complaint Received';

const RecipientsSchema = z.array(z.object({ emailAddress: z.string().min(3).max(320) })).max(50);
const MailSchema = z.object({
  tags: z.record(z.string(), z.array(z.string()).max(10)).optional(),
});

const BounceEventSchema = z.object({
  'detail-type': z.literal(BOUNCE_DETAIL_TYPE),
  detail: z.object({
    mail: MailSchema,
    bounce: z.object({ bounceType: z.string(), bouncedRecipients: RecipientsSchema }),
  }),
});
const ComplaintEventSchema = z.object({
  'detail-type': z.literal(COMPLAINT_DETAIL_TYPE),
  detail: z.object({
    mail: MailSchema,
    complaint: z.object({ complainedRecipients: RecipientsSchema }),
  }),
});
export const SesEventSchema = z.union([BounceEventSchema, ComplaintEventSchema]);
export type SesEvent = z.infer<typeof SesEventSchema>;

export type SuppressionReason = 'bounce' | 'complaint';

export interface SesEventsResult {
  /** Profiles set to `suppressed`. Absent when none. */
  suppressed?: number;
  /** Recipients or events left untouched. */
  ignored: number;
  /** Why the whole event was ignored (never an address). */
  reason?: string;
}

/** Configuration set expected by this environment (`SES_CONFIGURATION_SET`, set by CDK). */
const expectedConfigurationSet = (): string | undefined => {
  const value = process.env.SES_CONFIGURATION_SET;
  return value === undefined || value === '' ? undefined : value;
};

const recipientsOf = (
  event: SesEvent,
): { reason: SuppressionReason; addresses: string[] } | null => {
  if (event['detail-type'] === BOUNCE_DETAIL_TYPE) {
    const { bounce } = event.detail;
    if (bounce.bounceType !== 'Permanent') return null;
    return { reason: 'bounce', addresses: bounce.bouncedRecipients.map((r) => r.emailAddress) };
  }
  const { complaint } = event.detail;
  return {
    reason: 'complaint',
    addresses: complaint.complainedRecipients.map((r) => r.emailAddress),
  };
};

/** Resolves the PROFILE key of the address owner through GSI2, or `undefined` when nobody matches. */
async function findProfileKey(
  hmac: string,
): Promise<{ PK: string; SK: string; GSI2PK: string } | undefined> {
  const { GSI2PK } = gsi2.email(hmac);
  const out = await getDocClient().send(
    new QueryCommand({
      TableName: mainTableName(),
      IndexName: MAIN_INDEX.GSI2,
      KeyConditionExpression: '#g = :g',
      ExpressionAttributeNames: { '#g': ATTR.GSI2PK },
      ExpressionAttributeValues: { ':g': GSI2PK },
      Limit: 5,
    }),
  );
  const match = (out.Items ?? []).find(
    (item) => typeof item.PK === 'string' && item.PK.startsWith('USER#') && item.SK === 'PROFILE',
  );
  return match === undefined ? undefined : { PK: match.PK as string, SK: 'PROFILE', GSI2PK };
}

/** Blind write (last writer wins). The index key in the condition protects against a stale index entry. */
async function suppress(
  key: { PK: string; SK: string; GSI2PK: string },
  reason: SuppressionReason,
  now: string,
): Promise<boolean> {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: { PK: key.PK, SK: key.SK },
        UpdateExpression: 'SET #eds = :s, #esa = :at, #esr = :r, #u = :at ADD #v :one',
        ConditionExpression: 'attribute_exists(PK) AND #g = :g',
        ExpressionAttributeNames: {
          '#eds': 'emailDeliveryStatus',
          '#esa': 'emailSuppressedAt',
          '#esr': 'emailSuppressedReason',
          '#u': ATTR.UPDATED_AT,
          '#v': ATTR.VERSION,
          '#g': ATTR.GSI2PK,
        },
        ExpressionAttributeValues: {
          ':s': 'suppressed',
          ':at': now,
          ':r': reason,
          ':g': key.GSI2PK,
          ':one': 1,
        },
      }),
    );
    return true;
  } catch (error) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') return false;
    throw error;
  }
}

/** Testable core: `now` is injected. The Lambda `handler` below must not expose it (Lambda passes the context 2nd). */
export const processSesEvent = async (event: unknown, now: Date): Promise<SesEventsResult> => {
  const parsed = SesEventSchema.safeParse(event);
  if (!parsed.success) {
    logger.warn('SesEventIgnored', { reason: 'invalid_event' });
    return { ignored: 1, reason: 'invalid_event' };
  }
  const expected = expectedConfigurationSet();
  const tags = parsed.data.detail.mail.tags?.[SES_CONFIGURATION_SET_TAG] ?? [];
  if (expected === undefined || !tags.includes(expected)) {
    logger.warn('SesEventIgnored', { reason: 'foreign_configuration_set' });
    return { ignored: 1, reason: 'foreign_configuration_set' };
  }
  const found = recipientsOf(parsed.data);
  if (found === null) {
    logger.info('SesEventIgnored', { reason: 'transient_bounce' });
    return { ignored: 1, reason: 'transient_bounce' };
  }

  const hashes = new Set<string>();
  for (const address of found.addresses) hashes.add(await emailHmac(normaliseEmail(address)));
  let suppressed = 0;
  let ignored = 0;
  let failures = 0;
  for (const hmac of hashes) {
    try {
      const key = await findProfileKey(hmac);
      if (key !== undefined && (await suppress(key, found.reason, now.toISOString())))
        suppressed += 1;
      else ignored += 1;
    } catch (error) {
      failures += 1;
      logger.error('SesEventRecipientFailed', {
        errorName: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
  logger.info('SesEventProcessed', { reason: found.reason, suppressed, ignored, failures });
  // A failure makes the async invoke retry (EventBridge: 2 retries, then the DLQ). The writes are idempotent.
  if (failures > 0) throw new Error('SES_EVENT_PROCESSING_FAILED');
  return { ...(suppressed > 0 ? { suppressed } : {}), ignored };
};

/** Lambda entry point: one parameter only, because the runtime passes its context object as the 2nd argument. */
export const handler = (event: unknown): Promise<SesEventsResult> =>
  processSesEvent(event, new Date());
