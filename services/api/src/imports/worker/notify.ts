// Worker notifications (CL-07) [US-044] [FR-126] [NFR-029]: the in-app notification of the three import outcomes and the
// best-effort email through the 001 mailer. Neither ever fails the worker: the import is already finalised.
// Without an SES sender (OQ-1: `MESSAGING_FROM_EMAIL_PARAM` not set) the email is skipped before any Cognito lookup and
// `ImportEmailSkipped { reason: 'no_sender' }` is logged. Nothing but ids, types and counts is logged (CL-32).
import { AdminGetUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { keys } from '@truffe-pet-health/shared/model/keys';
import type { ImportFailReason } from '@truffe-pet-health/shared/imports/limits';
import { cognitoClient } from '../../identity/cognito.ts';
import { getMailer, type Mailer } from '../../identity/mail/mailer.ts';
import { renderImportEmail } from '../../identity/mail/templates.ts';
import { writeNotification } from '../../notifications/write.ts';
import { getDocClient, mainTableName } from '../../platform/ddb.ts';
import { logger } from '../../platform/logger.ts';

export type NotifiableOutcome = 'ready_for_review' | 'partially_completed' | 'failed';

const NOTIFICATION: Record<
  NotifiableOutcome,
  { type: string; titleKey: string; template: 'import_ready' | 'import_failed' }
> = {
  ready_for_review: {
    type: 'import_ready',
    titleKey: 'notifications.import.ready',
    template: 'import_ready',
  },
  partially_completed: {
    type: 'import_partially_completed',
    titleKey: 'notifications.import.partiallyCompleted',
    template: 'import_ready',
  },
  failed: {
    type: 'import_failed',
    titleKey: 'notifications.import.failed',
    template: 'import_failed',
  },
};

export interface NotifyInput {
  sub: string;
  importId: string;
  fileCount: number;
  outcome: NotifiableOutcome;
  reason?: ImportFailReason | undefined;
  /** The finalise instant (stored as `readyAt`): the notification slot, so a repeat is a no-op. */
  at: Date;
}

export interface NotifyDeps {
  mailer?: Pick<Mailer, 'send'>;
  /** Account email, or undefined (Cognito `AdminGetUser`); only called when a sender is configured. */
  getEmail?: (sub: string) => Promise<string | undefined>;
  senderConfigured?: () => boolean;
  webBase?: () => string;
}

const defaultGetEmail = async (sub: string): Promise<string | undefined> => {
  const poolId = process.env.USER_POOL_ID;
  if (!poolId) return undefined;
  const out = await cognitoClient.send(
    new AdminGetUserCommand({ UserPoolId: poolId, Username: sub }),
  );
  return out.UserAttributes?.find((a) => a.Name === 'email')?.Value;
};

const defaultSenderConfigured = (): boolean =>
  (process.env.MESSAGING_FROM_EMAIL_PARAM ?? '') !== '';

interface ProfileNotify {
  language: 'fr' | 'en';
  emails: boolean;
}

async function readProfile(sub: string): Promise<ProfileNotify> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.userProfile(sub),
      ProjectionExpression: '#lang, #notify',
      ExpressionAttributeNames: { '#lang': 'language', '#notify': 'notify' },
      ConsistentRead: true,
    }),
  );
  const item = out.Item as
    { language?: unknown; notify?: { importReadyEmails?: unknown } } | undefined;
  return {
    language: item?.language === 'en' ? 'en' : 'fr',
    emails: item?.notify?.importReadyEmails !== false,
  };
}

/** In-app notification, then the email. Errors are logged by name and swallowed. */
export async function notifyImportFinished(
  input: NotifyInput,
  deps: NotifyDeps = {},
): Promise<void> {
  const spec = NOTIFICATION[input.outcome];
  const at = input.at.toISOString();
  try {
    await writeNotification({
      sub: input.sub,
      type: spec.type,
      at,
      dedupeKey: `import#${input.importId}#${at}`,
      titleKey: spec.titleKey,
      params: {
        importId: input.importId,
        fileCount: input.fileCount,
        ...(input.reason !== undefined && { reason: input.reason }),
      },
      link: `/app/imports/${input.importId}`,
      now: input.at,
    });
  } catch (error) {
    logger.error('ImportNotificationFailed', {
      importId: input.importId,
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
  }

  try {
    const profile = await readProfile(input.sub);
    if (!profile.emails) {
      logger.info('ImportEmailSkipped', { importId: input.importId, reason: 'opted_out' });
      return;
    }
    if (!(deps.senderConfigured ?? defaultSenderConfigured)()) {
      logger.info('ImportEmailSkipped', { importId: input.importId, reason: 'no_sender' });
      return;
    }
    const to = await (deps.getEmail ?? defaultGetEmail)(input.sub);
    if (to === undefined) {
      logger.info('ImportEmailSkipped', { importId: input.importId, reason: 'no_address' });
      return;
    }
    const base = (deps.webBase ?? (() => process.env.WEB_BASE_URL ?? ''))();
    await (deps.mailer ?? getMailer()).send({
      to,
      label: spec.template,
      content: renderImportEmail(
        spec.template,
        profile.language,
        `${base}/app/imports/${input.importId}`,
      ),
    });
  } catch (error) {
    logger.error('ImportEmailFailed', {
      importId: input.importId,
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
  }
}
