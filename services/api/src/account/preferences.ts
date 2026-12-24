// GET|PUT /v1/me/preferences [US-008] [FR-016] [FR-017] [FR-019] [NFR-011] [NFR-014] (CL-06).
// Reads PROFILE (+ the non-expired `EMAILCHANGE` item) and applies the defaults of CL-06 when `notify` is absent.
// PUT replaces the editable fields under optimistic locking (`If-Match` = PROFILE.version, 409 `VERSION_CONFLICT`
// carrying the current state). The language is written in the same PROFILE update (one version bump) then mirrored to Cognito `locale`. A change of time
// zone, send time or email reminders calls the registry hook `onNotifyPreferencesChanged`. The audit entry lists the
// names of the changed fields only, never their values.
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ACCOUNT_LIMITS, ACCOUNT_RATE_SCOPES } from '@truffe-pet-health/shared/account/limits';
import {
  DEFAULT_NOTIFY_PREFERENCES,
  IfMatchSchema,
  PreferencesUpdateSchema,
  type NotifyPreferences,
  type Preferences,
  type PreferencesUpdate,
} from '@truffe-pet-health/shared/api/account';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { ATTR, keys } from '@truffe-pet-health/shared/model/keys';
import { setCognitoLocale } from '../identity/cognito.ts';
import { getProfile, type UserProfileItem } from '../identity/profile.ts';
import { writeAudit } from '../platform/audit.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { ConflictError, NotFoundError, ValidationError } from '../platform/errors.ts';
import { ok } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import { route } from '../platform/middleware/index.ts';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';
import { invalidateSession } from '../platform/middleware/session-guard.ts';
import { onNotifyPreferencesChanged } from './registry.ts';
import { getPendingEmailChange } from './email-change.ts';

export const PREFERENCES_RATE_LIMIT: RateLimitOptions = {
  scope: ACCOUNT_RATE_SCOPES.preferences,
  key: 'sub',
  ...ACCOUNT_LIMITS.preferences,
};

const userPoolId = (): string => {
  const value = process.env.USER_POOL_ID;
  if (!value) throw new Error('Missing environment variable USER_POOL_ID');
  return value;
};

const sortDescending = (days: readonly number[]): number[] => [...days].sort((a, b) => b - a);

const notifyOf = (profile: UserProfileItem): NotifyPreferences => {
  const stored = (profile.notify ?? {}) as Partial<NotifyPreferences>;
  return {
    ...DEFAULT_NOTIFY_PREFERENCES,
    ...stored,
    // FR-098 (data-model 2.9): absent = true.
    overdueFollowUps: stored.overdueFollowUps ?? true,
    defaultLeadDays: sortDescending(
      stored.defaultLeadDays ?? DEFAULT_NOTIFY_PREFERENCES.defaultLeadDays,
    ),
  };
};

/** `Preferences` view of a PROFILE item (the `pendingEmailChange` part is added by `loadPreferences`). */
export const toPreferences = (profile: UserProfileItem): Preferences => {
  const displayName = profile.displayName;
  return {
    ...(typeof displayName === 'string' && displayName !== '' ? { displayName } : {}),
    language: profile.language,
    timeZone: profile.timeZone,
    homeCountry: profile.homeCountry as Preferences['homeCountry'],
    notify: notifyOf(profile),
    version: profile.version,
  };
};

export const loadPreferences = async (sub: string): Promise<Preferences> => {
  const profile = await getProfile(sub);
  if (profile === undefined) throw new NotFoundError();
  const view = toPreferences(profile);
  const pending = await getPendingEmailChange(sub);
  if (pending === undefined) return view;
  return {
    ...view,
    pendingEmailChange: {
      newEmailMasked: pending.newEmailMasked,
      expiresAt: new Date(pending.expiresAt * 1000).toISOString(),
    },
  };
};

const etag = (version: number): Record<string, string> => ({ etag: `"v${version}"` });

/** `If-Match` header → expected version; missing or malformed is a 400 on the header (contract). */
export const expectedVersion = (headers: Record<string, string | undefined>): number => {
  const raw = headers['if-match'] ?? headers['If-Match'];
  const issue = (code: string) =>
    new ValidationError({ details: { issues: [{ path: ['header', 'If-Match'], code }] } });
  if (raw === undefined || raw === '') throw issue('required');
  const parsed = IfMatchSchema.safeParse(raw.trim());
  if (!parsed.success) throw issue('invalid_format');
  return parsed.data;
};

/** Names of the fields that differ between the stored and the requested state (values are never listed). */
export const changedFields = (current: Preferences, next: PreferencesUpdate): string[] => {
  const changed: string[] = [];
  if ((current.displayName ?? null) !== (next.displayName ?? null)) changed.push('displayName');
  if (current.language !== next.language) changed.push('language');
  if (current.timeZone !== next.timeZone) changed.push('timeZone');
  if (current.homeCountry !== next.homeCountry) changed.push('homeCountry');
  const wanted = { ...next.notify, defaultLeadDays: sortDescending(next.notify.defaultLeadDays) };
  for (const key of Object.keys(wanted) as (keyof NotifyPreferences)[]) {
    if (JSON.stringify(current.notify[key]) !== JSON.stringify(wanted[key])) {
      changed.push(`notify.${key}`);
    }
  }
  return changed;
};

/** Fields whose change calls the registry hook (004 re-plans on `timeZone` and `sendTime`, FR-098 / FR-102). */
export const NOTIFY_HOOK_FIELDS: ReadonlySet<string> = new Set([
  'timeZone',
  'notify.sendTime',
  'notify.emailReminders',
  'notify.weeklyDigest',
]);

export const updatePreferences = async (
  sub: string,
  expected: number,
  next: PreferencesUpdate,
  correlationId: string | undefined,
): Promise<Preferences> => {
  const profile = await getProfile(sub);
  if (profile === undefined) throw new NotFoundError();
  const current = toPreferences(profile);
  const conflict = async (): Promise<never> => {
    throw new ConflictError({ details: { current: await loadPreferences(sub) } });
  };
  if (current.version !== expected) return conflict();
  const changed = changedFields(current, next);
  if (changed.length === 0) return loadPreferences(sub);

  const hasName = next.displayName !== undefined && next.displayName !== null;
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.userProfile(sub),
        UpdateExpression: `SET #tz = :tz, #hc = :hc, #lang = :lang, #notify = :notify, #u = :now${
          hasName ? ', #dn = :dn' : ''
        }${hasName ? '' : ' REMOVE #dn'} ADD #v :one`,
        ConditionExpression: 'attribute_exists(PK) AND #v = :expected',
        ExpressionAttributeNames: {
          '#tz': 'timeZone',
          '#hc': 'homeCountry',
          '#lang': 'language',
          '#notify': 'notify',
          '#dn': 'displayName',
          '#u': ATTR.UPDATED_AT,
          '#v': ATTR.VERSION,
        },
        ExpressionAttributeValues: {
          ':tz': next.timeZone,
          ':hc': next.homeCountry,
          ':lang': next.language,
          ':notify': {
            ...next.notify,
            defaultLeadDays: sortDescending(next.notify.defaultLeadDays),
          },
          ...(hasName ? { ':dn': next.displayName } : {}),
          ':now': new Date().toISOString(),
          ':one': 1,
          ':expected': expected,
        },
      }),
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
      return conflict();
    }
    throw error;
  }
  if (changed.includes('language')) await setCognitoLocale(userPoolId(), sub, next.language);
  invalidateSession(sub);
  await writeAudit({
    action: AuditAction.PREFERENCES_CHANGED,
    actorId: sub,
    targetType: 'user',
    targetId: sub,
    correlationId: correlationId ?? '',
    reason: `changed=${changed.join(',')}`,
  });
  const hookFields = changed.filter((f) => NOTIFY_HOOK_FIELDS.has(f));
  if (hookFields.length > 0) {
    try {
      await onNotifyPreferencesChanged({ sub, changed: hookFields });
    } catch (error) {
      // The preferences are saved; a failing listener must not fail the request.
      logger.error('NotifyPreferencesHookFailed', {
        event: 'NotifyPreferencesHookFailed',
        errorName: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
  return loadPreferences(sub);
};

/** Protected route. */
export const getPreferences = route({}, async ({ auth, correlationId }) => {
  const preferences = await loadPreferences(auth.sub);
  return ok(preferences, { correlationId, headers: etag(preferences.version) });
});

/** Protected route; body validated with `PreferencesUpdateSchema`, rate limit `preferences-sub`. */
export const putPreferences = route<undefined, undefined, PreferencesUpdate>(
  { schemas: { body: PreferencesUpdateSchema }, rateLimit: [PREFERENCES_RATE_LIMIT] },
  async ({ auth, body, event, correlationId }) => {
    const expected = expectedVersion(event.headers ?? {});
    const preferences = await updatePreferences(auth.sub, expected, body, correlationId);
    return ok(preferences, { correlationId, headers: etag(preferences.version) });
  },
);
