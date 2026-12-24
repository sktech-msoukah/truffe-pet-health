// Preferences listener (plan D15, CL-06, AP-21) [FR-098] [FR-101] [US-035] [US-037]: re-plans the notification entries
// of a user when the time zone or the send time changes, and switches the weekly digest entry on or off.
// Registered at module load in the `api-account` bundle (`account/handler.ts` imports this file). Called after the
// PROFILE update committed; a failure is logged by `updatePreferences` and never fails the request (the sender's
// lazy re-plan, data-model 5.3, is the safety net). `emailReminders` is checked at send time, so it needs no work.
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { keys } from '@truffe-pet-health/shared/model/keys';
import {
  registerNotifyPreferencesListener,
  type NotifyPreferencesChange,
} from '../../account/registry.ts';
import {
  buildDigestEntry,
  cancelDigestEntries,
  readPlanningProfile,
  replanUser,
  writeDigestEntry,
} from '../../notifications/materialise.ts';
import { getDocClient, mainTableName } from '../../platform/ddb.ts';

const REPLAN_FIELDS = ['timeZone', 'notify.sendTime'] as const;
const DIGEST_FIELD = 'notify.weeklyDigest';

/** Current `notify.weeklyDigest` (strongly consistent): the hook carries field names, never values. */
async function weeklyDigestEnabled(sub: string): Promise<boolean> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.userProfile(sub),
      ProjectionExpression: '#notify',
      ExpressionAttributeNames: { '#notify': 'notify' },
      ConsistentRead: true,
    }),
  );
  const notify = out?.Item?.notify as { weeklyDigest?: unknown } | undefined;
  return notify?.weeklyDigest === true;
}

export async function replanOnPreferencesChange(
  change: NotifyPreferencesChange,
  now: Date = new Date(),
): Promise<void> {
  const needsReplan = REPLAN_FIELDS.some((field) => change.changed.includes(field));
  const digestChanged = change.changed.includes(DIGEST_FIELD);
  let firstError: unknown;
  if (needsReplan) {
    try {
      await replanUser(change.sub, now);
    } catch (error) {
      firstError = error;
    }
  }
  if (digestChanged) {
    try {
      if (await weeklyDigestEnabled(change.sub)) {
        // Planned with the already committed zone and send time; a digest entry that exists is left as it is.
        const profile = await readPlanningProfile(change.sub);
        await writeDigestEntry(buildDigestEntry({ sub: change.sub, profile, now }));
      } else {
        await cancelDigestEntries(change.sub);
      }
    } catch (error) {
      firstError ??= error;
    }
  }
  if (firstError !== undefined) {
    throw firstError instanceof Error ? firstError : new Error('preferences re-plan failed');
  }
}

registerNotifyPreferencesListener((change) => replanOnPreferencesChange(change));
