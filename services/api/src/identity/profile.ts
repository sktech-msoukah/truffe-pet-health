// UserProfile access of the identity slice (data-model.md sections 2.3, 2.4 and 3, items 001-C / 001-F) [FR-003] [FR-034].
// `setLanguage` is shared with 002 (language preference).
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  GetCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  ATTR,
  gsi2,
  isExpired,
  keys,
  type Lang,
  type PrimaryKey,
} from '@truffe-pet-health/shared/model/keys';
import { NotFoundError } from '../platform/errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import { setCognitoLocale } from './cognito.ts';

const doc = {
  send: (...args: Parameters<ReturnType<typeof getDocClient>['send']>) =>
    getDocClient().send(...args),
} as Pick<ReturnType<typeof getDocClient>, 'send'>;

const table = (): string => mainTableName();

export const DEFAULT_TIME_ZONE = 'Europe/Paris';

export interface PendingConsentRef {
  seq: number;
  versionLabel: string;
  lang: Lang;
}

/** `SIGNUP#<emailHmac>` item (data-model.md 2.1), as read by the post-confirmation trigger. */
export interface PendingSignUpItem {
  /** 128-bit base64url nonce checked by the pre-sign-up trigger (data-model.md 2.1). */
  nonce: string;
  /** ISO instant of the nonce issue; the trigger accepts <= 5 min. */
  nonceIssuedAt: string;
  language: Lang;
  timeZone?: string;
  consents: {
    terms: PendingConsentRef;
    privacy: PendingConsentRef;
    age15: { seq: number };
  };
  acceptedAt: string;
}

export interface UserProfileItem {
  PK: string;
  SK: string;
  entityType: 'UserProfile';
  status: string;
  emailVerified: boolean;
  language: Lang;
  timeZone: string;
  homeCountry: string;
  consents: { terms: { seq: number; at: string }; privacy: { seq: number; at: string } };
  tokensValidAfter: string;
  mfaEnabled: boolean;
  GSI2PK: string;
  GSI2SK: string;
  createdAt: string;
  updatedAt: string;
  version: number;
  [attribute: string]: unknown;
}

export const getProfile = async (sub: string): Promise<UserProfileItem | undefined> => {
  const out = await doc.send(
    new GetCommand({ TableName: table(), Key: keys.userProfile(sub), ConsistentRead: true }),
  );
  return out.Item as UserProfileItem | undefined;
};

/** Reads the pending sign-up (001-B / 001-C), consistently. */
export const getPendingSignUp = async (
  emailHmac: string,
): Promise<PendingSignUpItem | undefined> => {
  const out = await doc.send(
    new GetCommand({
      TableName: table(),
      Key: keys.pendingSignUp(emailHmac),
      ConsistentRead: true,
    }),
  );
  const item = out.Item as (PendingSignUpItem & { expiresAt?: number }) | undefined;
  // TTL deletion is lazy (data-model §8): an item past `expiresAt` is absent.
  if (item === undefined || isExpired(item.expiresAt, new Date())) return undefined;
  return item;
};

export interface CreateProfileInput {
  sub: string;
  emailHmac: string;
  pending: PendingSignUpItem;
  /** Confirmation instant (ISO); defaults to now. */
  now?: string;
  /** Origin of the consent records (data-model 2.4); default `sign-up`. */
  source?: 'sign-up' | 'first-sign-in';
  /** Pending item deleted in the transaction; default `SIGNUP#<emailHmac>`, `null` = none (consent recovery). */
  pendingKey?: PrimaryKey | null;
  /** `PROFILE.mfaEnabled` at creation (consent recovery reads it from Cognito); default false. */
  mfaEnabled?: boolean;
  /** Session epoch at creation (ISO); default `now`. Consent recovery passes the epoch so the caller's token stays valid. */
  tokensValidAfter?: string;
}

const isConditionFailure = (err: unknown): boolean => {
  if (!(err instanceof TransactionCanceledException)) return false;
  return (err.CancellationReasons ?? []).some((r) => r.Code === 'ConditionalCheckFailed');
};

/**
 * Transaction 001-C: Put PROFILE (condition not exists), Put the 3 CONSENT# records, Delete SIGNUP#.
 * Idempotent: when the profile already exists (retried invocation) nothing is written and `'exists'` is returned.
 */
export const createProfileWithConsents = async (
  input: CreateProfileInput,
): Promise<'created' | 'exists'> => {
  const { sub, emailHmac, pending } = input;
  const source = input.source ?? 'sign-up';
  const pendingKey =
    input.pendingKey === undefined ? keys.pendingSignUp(emailHmac) : input.pendingKey;
  const now = input.now ?? new Date().toISOString();
  const { terms, privacy, age15 } = pending.consents;
  const at = pending.acceptedAt;
  const lang = pending.language;
  const inactiveBucket = gsi2.inactive(now.slice(0, 7), sub);
  const consent = (
    docType: 'terms' | 'privacy' | 'age15',
    seq: number,
    versionLabel: string,
    consentLang: Lang,
  ) => ({
    Put: {
      TableName: table(),
      Item: {
        ...keys.consentRecord(sub, docType, at),
        [ATTR.ENTITY_TYPE]: 'ConsentRecord',
        docType,
        seq,
        versionLabel,
        lang: consentLang,
        source,
        acceptedAt: at,
      },
    },
  });
  try {
    await doc.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: table(),
              Item: {
                ...keys.userProfile(sub),
                ...gsi2.email(emailHmac),
                [ATTR.ENTITY_TYPE]: 'UserProfile',
                status: 'active',
                emailVerified: true,
                language: lang,
                timeZone: pending.timeZone ?? DEFAULT_TIME_ZONE,
                homeCountry: 'FR',
                consents: {
                  terms: { seq: terms.seq, at },
                  privacy: { seq: privacy.seq, at },
                },
                tokensValidAfter: input.tokensValidAfter ?? now,
                mfaEnabled: input.mfaEnabled ?? false,
                [ATTR.CREATED_AT]: now,
                [ATTR.UPDATED_AT]: now,
                [ATTR.VERSION]: 1,
              },
              ConditionExpression: 'attribute_not_exists(PK)',
            },
          },
          consent('terms', terms.seq, terms.versionLabel, terms.lang),
          consent('privacy', privacy.seq, privacy.versionLabel, privacy.lang),
          consent('age15', age15.seq, String(age15.seq), lang),
          // CL-13/F-01: unconditional ACTIVITY upsert (post-auth may already have written it before consent recovery).
          {
            Update: {
              TableName: table(),
              Key: keys.userActivity(sub),
              UpdateExpression:
                'SET #et = :et, lastSignInAt = if_not_exists(lastSignInAt, :now), #gsi2pk = if_not_exists(#gsi2pk, :gsi2pk), #gsi2sk = if_not_exists(#gsi2sk, :gsi2sk), #updatedAt = :now',
              ExpressionAttributeNames: {
                '#et': ATTR.ENTITY_TYPE,
                '#gsi2pk': ATTR.GSI2PK,
                '#gsi2sk': ATTR.GSI2SK,
                '#updatedAt': ATTR.UPDATED_AT,
              },
              ExpressionAttributeValues: {
                ':et': 'UserActivity',
                ':now': now,
                ':gsi2pk': inactiveBucket.GSI2PK,
                ':gsi2sk': inactiveBucket.GSI2SK,
              },
            },
          },
          ...(pendingKey === null ? [] : [{ Delete: { TableName: table(), Key: pendingKey } }]),
        ],
      }),
    );
    return 'created';
  } catch (err) {
    if (isConditionFailure(err)) {
      logger.info('PROFILE_ALREADY_EXISTS');
      return 'exists';
    }
    throw err;
  }
};

const updateProfile = async (
  sub: string,
  setExpr: string,
  values: Record<string, unknown>,
  names: Record<string, string> = {},
  removeExpr?: string,
): Promise<string> => {
  const now = new Date().toISOString();
  try {
    await doc.send(
      new UpdateCommand({
        TableName: table(),
        Key: keys.userProfile(sub),
        UpdateExpression: `SET ${setExpr}, updatedAt = :now${removeExpr === undefined ? '' : ` REMOVE ${removeExpr}`} ADD #v :one`,
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeNames: { '#v': ATTR.VERSION, ...names },
        ExpressionAttributeValues: { ...values, ':now': now, ':one': 1 },
      }),
    );
  } catch (err) {
    if (err instanceof Error && err.name === 'ConditionalCheckFailedException') {
      throw new NotFoundError({ cause: err });
    }
    throw err;
  }
  return now;
};

/** Invalidates earlier sessions (sign-out-all, password reset). Returns the new `tokensValidAfter` instant. */
export const bumpTokensValidAfter = async (sub: string): Promise<string> => {
  const now = new Date().toISOString();
  await updateProfile(sub, 'tokensValidAfter = :t', { ':t': now });
  return now;
};

export const setMfaEnabled = async (sub: string, enabled: boolean): Promise<void> => {
  // CL-18: enabling MFA again clears the support reset marker.
  await updateProfile(
    sub,
    'mfaEnabled = :m',
    { ':m': enabled },
    {},
    enabled ? 'mfaResetAt' : undefined,
  );
};

/** Writes PROFILE.language then the Cognito `locale` attribute (FR-034). Both writes are idempotent. */
export const setLanguage = async (
  userPoolId: string,
  sub: string,
  language: Lang,
): Promise<void> => {
  await updateProfile(sub, '#lang = :l', { ':l': language }, { '#lang': 'language' });
  await setCognitoLocale(userPoolId, sub, language);
};

/**
 * Removes a pending sign-up (used when Cognito rejects the account after the pending write). With `nonce`, only the
 * caller's own item is deleted: a concurrent sign-up that overwrote it keeps its item (the condition failure is ignored).
 */
export const deletePendingSignUp = async (emailHmac: string, nonce?: string): Promise<void> => {
  try {
    await doc.send(
      new DeleteCommand({
        TableName: table(),
        Key: keys.pendingSignUp(emailHmac),
        ...(nonce === undefined
          ? {}
          : {
              ConditionExpression: 'nonce = :mine',
              ExpressionAttributeValues: { ':mine': nonce },
            }),
      }),
    );
  } catch (err) {
    if (
      nonce !== undefined &&
      err instanceof Error &&
      err.name === 'ConditionalCheckFailedException'
    )
      return;
    throw err;
  }
};
