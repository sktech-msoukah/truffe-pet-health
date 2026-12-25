// Lambda entry `truffe-pet-health-<env>-notification-sweep` (CL-18, CL-28, plan D2) [FR-101] [FR-107] [NFR-006]
// [NFR-029]. Invoked by EventBridge Scheduler `rate(5 minutes)` (event `{}` or `{ "mode": "run" }`), by the post-deploy
// smoke (`{ "mode": "probe" }`) and, on dev only, by the acceptance suite (`{ "mode": "test", ... }`).
//
// Environment (CDK, T029): MAIN_TABLE_NAME, USER_POOL_ID, APP_ENV, WEB_BASE_URL, API_BASE_URL,
//   SES_SEND_RATE (emails/s: dev 1, prod 10), SWEEP_GROUPS_PER_SECOND (groups/s: dev 1, prod 20),
//   MESSAGING_FROM_EMAIL_PARAM, MESSAGING_CONFIGURATION_SET_PARAM, EMAIL_ALLOW_LIST (dev),
//   ALLOW_CLOCK_OVERRIDE=true (dev ONLY, never in prod; an infra test asserts it), the HMAC key parameter of
//   `platform/secrets.ts` (api/email-hmac-key). Memory 512 MB, timeout 290 s, no retry on the schedule.
// IAM (T029, T032): dynamodb GetItem, BatchGetItem, Query, PutItem, UpdateItem, TransactWriteItems on the main table
//   and its indexes (GSI1 and GSI2 `Query`); cognito-idp:AdminGetUser on the user pool; ses:SendEmail (identity and
//   configuration set); ssm:GetParameter(s) on the messaging parameters and api/email-hmac-key; kms:Decrypt when
//   the parameters use a customer key; X-Ray PutTraceSegments (Tracing PASS_THROUGH, CD-4).
// Thrown errors (`SweepGroupError`, `StuckSendingError`, `NotificationBacklogError`) fail the invocation and feed the
// CD-2 alarm. A failed user group is moved aside (`parkGroup`) and does not stop the other users (T038, 10.2).
import { z } from 'zod';
import { logger, metrics } from '../platform/logger.ts';
import {
  createSenderDeps,
  parkFailedGroup,
  processUserGroup,
  registerDoseChain,
} from './sender.ts';
import { handleSweepEvent, type SweepDeps, type SweepEvent } from './sweep.ts';

// Explicit registration (never a bare side-effect import: `sideEffects: false` bundles drop it); the marker
// `notifications.dose-chain-hook` is asserted in the bundle by `check-bundles` (T026).
registerDoseChain();

const SLOT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

export const SweepEventSchema = z.union([
  z.object({ mode: z.literal('run').optional() }),
  z.object({ mode: z.literal('probe') }),
  z.object({
    mode: z.literal('test'),
    asOf: z.iso.datetime().optional(),
    onlySub: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9-]+$/),
    slots: z.array(z.string().regex(SLOT)).min(1).max(12),
    capture: z.boolean().optional(),
  }),
]);

export const parseSweepEvent = (event: unknown): SweepEvent =>
  SweepEventSchema.parse(event ?? {}) as SweepEvent;

export const createSweepDeps = (owner: string): SweepDeps => {
  const started = Date.now();
  return {
    now: () => new Date(),
    owner,
    allowClockOverride: process.env.ALLOW_CLOCK_OVERRIDE === 'true',
    elapsedMs: () => Date.now() - started,
    parkGroup: parkFailedGroup,
    makeProcessor: ({ capture, now }) => {
      const sender = createSenderDeps({
        capture,
        ...(now === undefined ? {} : { now: () => now }),
      });
      return (sub, sks) => processUserGroup(sub, sks, sender);
    },
  };
};

export const handler = async (
  event: unknown,
  context: { awsRequestId: string },
): Promise<unknown> => {
  try {
    return await handleSweepEvent(parseSweepEvent(event), createSweepDeps(context.awsRequestId));
  } finally {
    metrics.publishStoredMetrics();
    logger.resetKeys();
  }
};
