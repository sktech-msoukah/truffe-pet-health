// `account-jobs` (daily 03:00 Europe/Paris, CL-04, CL-13, plan D13/D17) [FR-215] [FR-029] [FR-021] [US-011] [US-013] [NFR-029].
// One handler, four phases run in order (a single phase can be asked for with `event.phase`):
//   inactivity-warn   INACTIVE#<month> buckets <= now - 36 months -> warning email -> PURGEDUE#<today + 30 d>
//   inactivity-purge  PURGEDUE#<date> from the `purgeDueLastDateDone` watermark + 1 to today (F-03) -> startAccountDeletion
//   reconcile         PURGEPENDING evidence older than 1 h without a live execution -> restart (`-r<n>`); stuck exports -> failed
//   legal-campaign    material terms/privacy version without a completed watermark -> email to every user (F-05)
// Dev only: `event.asOf` replaces the clock when `ALLOW_CLOCK_OVERRIDE=true`; the purge phase then queries
// `asOf - 30 d ... asOf` and leaves its watermark untouched. No email address, token or name is logged.
import { AdminGetUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { ACCOUNT_CONSTANTS } from '@truffe-pet-health/shared/account/limits';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import {
  getManifest,
  type LegalDocType,
  type LegalManifestEntry,
} from '@truffe-pet-health/shared/legal/manifest';
import { ATTR, GSI2_PK, MAIN_INDEX, keys, type Lang } from '@truffe-pet-health/shared/model/keys';
import { cognitoClient } from '../identity/cognito.ts';
import { BASELINE_SEQ } from '../identity/legal-versions.ts';
import { getMailer, type Mailer } from '../identity/mail/mailer.ts';
import { writeAudit, type AuditInput } from '../platform/audit.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import { describePetPurgeExecution, startPetPurgeExecution } from '../pets/deletion-sfn.ts';
import { resumeDeletion } from '../documents/delete.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { emailDateTime } from './email-date.ts';
import { startAccountDeletion, type StartDeletionResult } from './deletion.ts';
import {
  describePurgeExecution,
  startPurgeExecution,
  type DescribePurge,
  type StartPurge,
} from './sfn.ts';

export const JOB_PHASES = [
  'inactivity-warn',
  'inactivity-purge',
  'reconcile',
  'legal-campaign',
] as const;
export type JobPhase = (typeof JOB_PHASES)[number];

export interface JobEvent {
  phase?: JobPhase | 'all';
  /** ISO instant replacing the clock (dev only, `ALLOW_CLOCK_OVERRIDE=true`). */
  asOf?: string;
}

export const TIME_BUDGET_MS = 8 * 60_000;
export const CAMPAIGN_PAGE_SIZE = 50;
/** Pause after EVERY examined user (strong GetItem + AdminGetUser): ~3 RCU/s, inside the 3 RCU dev limit. */
export const CAMPAIGN_PACE_MS = 350;
export const CAMPAIGN_INACTIVE_MONTHS = 37;
export const RECONCILE_AFTER_MS = 3_600_000;
export const EXPORT_STUCK_AFTER_MS = 24 * 3_600_000;
/** CL-29: documents stuck in `deleting` for more than this are resumed; at most this many per run (AP-93). */
export const DOC_DELETE_AFTER_MS = 3_600_000;
export const DOC_DELETE_MAX_PER_RUN = 100;
const EARLIEST_BUCKET = '2026-01';
const DAY_MS = 86_400_000;
const MAX_RESTARTS = 20;

export interface JobDeps {
  now?: () => Date;
  /** Monotonic-ish millisecond clock for the time budget. */
  clock?: () => number;
  budgetMs?: number;
  sleep?: (ms: number) => Promise<void>;
  mailer?: Pick<Mailer, 'send'>;
  /** Address of the user (`AdminGetUser`); undefined when the Cognito user does not exist. */
  getEmail?: (sub: string) => Promise<string | undefined>;
  startDeletion?: typeof startAccountDeletion;
  describePurge?: DescribePurge;
  startPurge?: StartPurge;
  /** `pet-purge` state machine (003, AP 003-M). */
  describePetPurge?: DescribePurge;
  startPetPurge?: StartPurge;
  manifest?: () => readonly LegalManifestEntry[];
  audit?: (input: AuditInput) => Promise<void>;
  env?: Readonly<Record<string, string | undefined>>;
  correlationId?: string;
}

export interface PhaseOutcome {
  phase: JobPhase;
  stopped?: 'budget' | 'cap';
  [counter: string]: unknown;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const errorName = (error: unknown): string =>
  error instanceof Error ? error.name : 'UnknownError';

const ymd = (d: Date): string => d.toISOString().slice(0, 10);
const ym = (d: Date): string => d.toISOString().slice(0, 7);
const addDays = (d: Date, n: number): Date => new Date(d.getTime() + n * DAY_MS);

/** Calendar subtraction clamped to the end of the target month (2028-02-29 - 36 months = 2025-02-28). */
export function subtractMonths(at: Date, months: number): Date {
  const total = at.getUTCFullYear() * 12 + at.getUTCMonth() - months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const out = new Date(at.getTime());
  out.setUTCFullYear(year, month, Math.min(at.getUTCDate(), lastDay));
  return out;
}

const nextMonth = (m: string): string => {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  return ym(new Date(Date.UTC(y, mo, 1)));
};
const prevMonth = (m: string): string => {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  return ym(new Date(Date.UTC(y, mo - 2, 1)));
};

const langOf = (value: unknown): Lang => (value === 'en' ? 'en' : 'fr');

const isConditionFailure = (error: unknown): boolean =>
  errorName(error) === 'ConditionalCheckFailedException';

/** Default `AdminGetUser` reader. */
export const getCognitoEmail = async (sub: string): Promise<string | undefined> => {
  const poolId = process.env.USER_POOL_ID;
  if (!poolId) throw new Error('Missing environment variable USER_POOL_ID');
  try {
    const out = await cognitoClient.send(
      new AdminGetUserCommand({ UserPoolId: poolId, Username: sub }),
    );
    return out.UserAttributes?.find((a) => a.Name === 'email')?.Value;
  } catch (error) {
    if (errorName(error) === 'UserNotFoundException') return undefined;
    throw error;
  }
};

interface Ctx {
  today: Date;
  asOf: boolean;
  table: string;
  correlationId: string;
  timeUp: () => boolean;
  sleep: (ms: number) => Promise<void>;
  mailer: Pick<Mailer, 'send'>;
  getEmail: (sub: string) => Promise<string | undefined>;
  startDeletion: typeof startAccountDeletion;
  describePurge: DescribePurge;
  startPurge: StartPurge;
  describePetPurge: DescribePurge;
  startPetPurge: StartPurge;
  manifest: () => readonly LegalManifestEntry[];
  audit: (input: AuditInput) => Promise<void>;
}

type Item = Record<string, unknown>;

async function getItem(ctx: Ctx, key: { PK: string; SK: string }): Promise<Item | undefined> {
  const out = await getDocClient().send(
    new GetCommand({ TableName: ctx.table, Key: { PK: key.PK, SK: key.SK }, ConsistentRead: true }),
  );
  return out.Item;
}

async function queryBucket(
  ctx: Ctx,
  bucket: string,
  startKey?: Item,
  limit?: number,
): Promise<{ items: Item[]; lastKey?: Item }> {
  const out = await getDocClient().send(
    new QueryCommand({
      TableName: ctx.table,
      IndexName: MAIN_INDEX.GSI2,
      KeyConditionExpression: '#pk = :pk',
      ExpressionAttributeNames: { '#pk': ATTR.GSI2PK },
      ExpressionAttributeValues: { ':pk': bucket },
      ExclusiveStartKey: startKey,
      ...(limit !== undefined && { Limit: limit }),
    }),
  );
  return { items: out.Items ?? [], ...(out.LastEvaluatedKey && { lastKey: out.LastEvaluatedKey }) };
}

/** `SYS#JOBS` item; campaign names contain '#' (`legal-notice#terms#0002`), which `keys.jobWatermark` rejects. */
const wmKey = (name: string): { PK: string; SK: string } => ({
  PK: keys.jobWatermark('x').PK,
  SK: name,
});

const subOf = (item: Item): string => String(item[ATTR.GSI2SK]);

async function setWatermark(
  ctx: Ctx,
  name: string,
  values: Record<string, unknown>,
  remove: string[] = [],
): Promise<void> {
  const key = wmKey(name);
  const names: Record<string, string> = { '#et': ATTR.ENTITY_TYPE, '#u': ATTR.UPDATED_AT };
  const vals: Record<string, unknown> = { ':et': 'JobWatermark', ':now': ctx.today.toISOString() };
  const sets = ['#et = :et', '#u = :now'];
  Object.entries(values).forEach(([k, v], i) => {
    names[`#a${i}`] = k;
    vals[`:a${i}`] = v;
    sets.push(`#a${i} = :a${i}`);
  });
  const removes = remove.map((k, i) => {
    names[`#r${i}`] = k;
    return `#r${i}`;
  });
  await getDocClient().send(
    new UpdateCommand({
      TableName: ctx.table,
      Key: { PK: key.PK, SK: key.SK },
      UpdateExpression: `SET ${sets.join(', ')}${removes.length ? ` REMOVE ${removes.join(', ')}` : ''}`,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: vals,
    }),
  );
}

const audit = (ctx: Ctx, input: Omit<AuditInput, 'actorId' | 'correlationId'>): Promise<void> =>
  ctx.audit({ actorId: 'anon', correlationId: ctx.correlationId, ...input });

// ---------------------------------------------------------------------------
// Phase 1: inactivity warnings (CL-13 a)
// ---------------------------------------------------------------------------

type WarnResult = 'scheduled' | 'retry' | 'skipped' | 'raced';

async function warnOne(ctx: Ctx, sub: string, inactiveKey: string): Promise<WarnResult> {
  const threshold = subtractMonths(ctx.today, ACCOUNT_CONSTANTS.inactivityMonths).toISOString();
  const activityKey = keys.userActivity(sub);
  const [activity, profile] = await Promise.all([
    getItem(ctx, activityKey),
    getItem(ctx, keys.userProfile(sub)),
  ]);
  if (activity?.[ATTR.GSI2PK] !== inactiveKey) return 'skipped';
  if ((typeof activity.lastSignInAt === 'string' ? activity.lastSignInAt : '9999') > threshold)
    return 'retry';
  if (profile?.status !== 'active') return 'skipped';
  const lang = langOf(profile.language);
  const purgeDate = addDays(ctx.today, ACCOUNT_CONSTANTS.inactivityNoticeDays);
  const attempts = typeof activity.noticeAttempts === 'number' ? activity.noticeAttempts : 0;

  let delivered = profile.emailDeliveryStatus === 'suppressed';
  if (!delivered) {
    const email = await ctx.getEmail(sub);
    if (email === undefined) return 'skipped';
    const outcome = await ctx.mailer.send({
      to: email,
      template: 'inactivityWarning',
      lang,
      params: {
        date: emailDateTime(purgeDate, lang, profile.timeZone),
      },
    });
    // A skipped send (no email sender configured) is NOT a delivered notice: wait, do not advance.
    if (outcome === 'skipped') return 'retry';
    delivered = outcome === 'sent';
  }
  const undeliverable = !delivered && attempts + 1 >= ACCOUNT_CONSTANTS.inactivityNoticeMaxAttempts;
  try {
    if (delivered || undeliverable) {
      await getDocClient().send(
        new UpdateCommand({
          TableName: ctx.table,
          Key: { PK: activityKey.PK, SK: activityKey.SK },
          UpdateExpression:
            'SET inactivityWarnedAt = :now, purgeDueOn = :due, #g1 = :g1, #g2 = :sub REMOVE noticeAttempts',
          ConditionExpression: '#g1 = :inactiveKey',
          ExpressionAttributeNames: { '#g1': ATTR.GSI2PK, '#g2': ATTR.GSI2SK },
          ExpressionAttributeValues: {
            ':now': ctx.today.toISOString(),
            ':due': ymd(purgeDate),
            ':g1': `PURGEDUE#${ymd(purgeDate)}`,
            ':sub': sub,
            ':inactiveKey': inactiveKey,
          },
        }),
      );
      await audit(ctx, {
        action: AuditAction.INACTIVITY_WARNED,
        targetType: 'user',
        targetId: sub,
        ...(undeliverable && { reason: 'notice_undeliverable' }),
      });
      return 'scheduled';
    }
    await getDocClient().send(
      new UpdateCommand({
        TableName: ctx.table,
        Key: { PK: activityKey.PK, SK: activityKey.SK },
        UpdateExpression: 'ADD noticeAttempts :one',
        ConditionExpression: '#g1 = :inactiveKey',
        ExpressionAttributeNames: { '#g1': ATTR.GSI2PK },
        ExpressionAttributeValues: { ':one': 1, ':inactiveKey': inactiveKey },
      }),
    );
    return 'retry';
  } catch (error) {
    if (isConditionFailure(error)) return 'raced';
    throw error;
  }
}

export async function inactivityWarnPhase(ctx: Ctx): Promise<PhaseOutcome> {
  const wm = await getItem(ctx, wmKey('inactivity'));
  const cutoffMonth = ym(subtractMonths(ctx.today, ACCOUNT_CONSTANTS.inactivityMonths));
  const last = typeof wm?.lastBucketDone === 'string' ? wm.lastBucketDone : undefined;
  let month = last ? nextMonth(last) : EARLIEST_BUCKET;
  const out: PhaseOutcome = {
    phase: 'inactivity-warn',
    scheduled: 0,
    retry: 0,
    skipped: 0,
    raced: 0,
  };
  let blocked: string | undefined;
  while (month <= cutoffMonth) {
    const bucket = `INACTIVE#${month}`;
    let startKey: Item | undefined;
    do {
      if (ctx.timeUp()) {
        out.stopped = 'budget';
        blocked ??= month;
        break;
      }
      const page = await queryBucket(ctx, bucket, startKey);
      for (const item of page.items) {
        try {
          const result = await warnOne(ctx, subOf(item), bucket);
          out[result] = (out[result] as number) + 1;
          if (result === 'retry') blocked ??= month;
        } catch (error) {
          logger.error('inactivity warning failed', { errorName: errorName(error) });
          blocked ??= month;
        }
      }
      startKey = page.lastKey;
    } while (startKey !== undefined);
    if (out.stopped) break;
    month = nextMonth(month);
  }
  // The cutoff month is never complete (later sign-ins of that month are not due yet): stop before it.
  const done = prevMonth(blocked && blocked < cutoffMonth ? blocked : cutoffMonth);
  if (!ctx.asOf && (last === undefined || done > last)) {
    await setWatermark(ctx, 'inactivity', { lastBucketDone: done, runAt: ctx.today.toISOString() });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Phase 2: inactivity purge from the PURGEDUE watermark (CL-13 b, F-03)
// ---------------------------------------------------------------------------

async function purgeOne(
  ctx: Ctx,
  sub: string,
  bucket: string,
): Promise<StartDeletionResult | 'skipped'> {
  const profile = await getItem(ctx, keys.userProfile(sub));
  if (profile === undefined || profile.status === 'deleting') return 'skipped';
  const email = (await ctx.getEmail(sub)) ?? '';
  return ctx.startDeletion(
    sub,
    {
      trigger: 'inactivity',
      actorId: 'anon',
      email,
      lang: langOf(profile.language),
      purgeDueKey: bucket,
      correlationId: ctx.correlationId,
    },
    { startPurge: ctx.startPurge, mailer: ctx.mailer },
  );
}

export async function inactivityPurgePhase(ctx: Ctx): Promise<PhaseOutcome> {
  const wm = ctx.asOf ? undefined : await getItem(ctx, wmKey('inactivity'));
  const doneDate =
    typeof wm?.purgeDueLastDateDone === 'string' ? wm.purgeDueLastDateDone : undefined;
  const dates: string[] = [];
  if (ctx.asOf) {
    for (let i = ACCOUNT_CONSTANTS.inactivityNoticeDays; i >= 0; i--)
      dates.push(ymd(addDays(ctx.today, -i)));
  } else {
    const end = ymd(ctx.today);
    for (
      let d = doneDate ? addDays(new Date(`${doneDate}T00:00:00Z`), 1) : ctx.today;
      ymd(d) <= end;
      d = addDays(d, 1)
    ) {
      dates.push(ymd(d));
    }
  }
  const out: PhaseOutcome = {
    phase: 'inactivity-purge',
    dates: dates.length,
    started: 0,
    cancelled: 0,
    skipped: 0,
    failed: 0,
  };
  let advanced: string | undefined;
  let contiguous = true;
  for (const date of dates) {
    if (ctx.timeUp()) {
      out.stopped = 'budget';
      break;
    }
    const bucket = `PURGEDUE#${date}`;
    let dateFailed = false;
    let startKey: Item | undefined;
    do {
      const page = await queryBucket(ctx, bucket, startKey);
      for (const item of page.items) {
        try {
          const result = await purgeOne(ctx, subOf(item), bucket);
          if (result === 'skipped') out.skipped = (out.skipped as number) + 1;
          else if (result.started) out.started = (out.started as number) + 1;
          else out.cancelled = (out.cancelled as number) + 1;
        } catch (error) {
          dateFailed = true;
          out.failed = (out.failed as number) + 1;
          logger.error('inactivity deletion failed', { date, errorName: errorName(error) });
        }
      }
      startKey = page.lastKey;
    } while (startKey !== undefined);
    if (dateFailed) contiguous = false;
    else if (contiguous) advanced = date;
  }
  if (!ctx.asOf && advanced !== undefined) {
    await setWatermark(ctx, 'inactivity', { purgeDueLastDateDone: advanced });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Phase 3: reconciler (CL-13 c)
// ---------------------------------------------------------------------------

async function restartPurge(ctx: Ctx, evidence: Item): Promise<'restarted' | 'ok'> {
  const deletionId = String(evidence.deletionId);
  let n = 0;
  let status = await ctx.describePurge(deletionId);
  while (n < MAX_RESTARTS) {
    const next = await ctx.describePurge(`${deletionId}-r${n + 1}`);
    if (next === 'ABSENT') break;
    n += 1;
    status = next;
  }
  if (status === 'RUNNING' || status === 'SUCCEEDED') return 'ok';
  const name = status === 'ABSENT' && n === 0 ? deletionId : `${deletionId}-r${n + 1}`;
  await ctx.startPurge({
    name,
    input: {
      sub: evidence.pendingSub,
      deletionId,
      trigger: evidence.trigger,
      requestedAt: evidence.requestedAt,
    },
  });
  return 'restarted';
}

/** Pages of the `PETPURGE` bucket read per run (it only holds pets being deleted: a handful). */
const MAX_PET_PURGE_PAGES = 20;

/** Restarts the `pet-purge` of a pet with no running execution: `<petId>`, then `<petId>-r<n>` (at most 20 restarts). */
async function restartPetPurge(ctx: Ctx, sub: string, petId: string): Promise<'restarted' | 'ok'> {
  let n = 0;
  let status = await ctx.describePetPurge(petId);
  while (n < MAX_RESTARTS) {
    const next = await ctx.describePetPurge(`${petId}-r${n + 1}`);
    if (next === 'ABSENT') break;
    n += 1;
    status = next;
  }
  if (status === 'RUNNING' || status === 'SUCCEEDED') return 'ok';
  const name = status === 'ABSENT' && n === 0 ? petId : `${petId}-r${n + 1}`;
  await ctx.startPetPurge({ name, input: { sub, petId } });
  return 'restarted';
}

/** AP 003-M: pets in `deleting` for more than 1 h (GSI2 `PETPURGE`, KEYS_ONLY) without a running purge are restarted. */
async function reconcilePetPurges(ctx: Ctx): Promise<{ restarted: number; failed: number }> {
  const cutoff = new Date(ctx.today.getTime() - RECONCILE_AFTER_MS).toISOString();
  const result = { restarted: 0, failed: 0 };
  let startKey: Item | undefined;
  for (let page = 0; page < MAX_PET_PURGE_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: ctx.table,
        IndexName: MAIN_INDEX.GSI2,
        KeyConditionExpression: '#pk = :pk AND #sk < :cutoff',
        ExpressionAttributeNames: { '#pk': ATTR.GSI2PK, '#sk': ATTR.GSI2SK },
        ExpressionAttributeValues: { ':pk': GSI2_PK.petPurge, ':cutoff': cutoff },
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of out.Items ?? []) {
      try {
        const metaPk = String(item[ATTR.PK]);
        if (!metaPk.startsWith('PET#')) continue;
        const meta = await getItem(ctx, { PK: metaPk, SK: 'META' });
        if (meta?.status !== 'deleting' || typeof meta.ownerId !== 'string') continue;
        const outcome = await restartPetPurge(ctx, meta.ownerId, metaPk.slice('PET#'.length));
        if (outcome === 'restarted') result.restarted += 1;
      } catch (error) {
        result.failed += 1;
        logger.error('pet purge reconcile failed', { errorName: errorName(error) });
      }
    }
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined || ctx.timeUp()) break;
  }
  return result;
}

async function failStuckExports(ctx: Ctx): Promise<number> {
  const cutoff = new Date(ctx.today.getTime() - EXPORT_STUCK_AFTER_MS).toISOString();
  const client = getDocClient();
  let failed = 0;
  let startKey: Item | undefined;
  do {
    if (ctx.timeUp()) break;
    const page = await client.send(
      new QueryCommand({
        TableName: ctx.table,
        IndexName: MAIN_INDEX.GSI2,
        KeyConditionExpression: '#g1 = :bucket AND #g2 < :cutoff',
        ExpressionAttributeNames: { '#g1': ATTR.GSI2PK, '#g2': ATTR.GSI2SK },
        ExpressionAttributeValues: { ':bucket': 'EXPORTPENDING', ':cutoff': cutoff },
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of page.Items ?? []) {
      const pk = String(item[ATTR.PK]);
      try {
        await client.send(
          new UpdateCommand({
            TableName: ctx.table,
            Key: { PK: pk, SK: String(item[ATTR.SK]) },
            UpdateExpression:
              'SET #status = :failed, failureCode = :code, #u = :now ADD #v :one REMOVE #g1, #g2',
            ConditionExpression: '#status = :pending',
            ExpressionAttributeNames: {
              '#status': 'status',
              '#u': ATTR.UPDATED_AT,
              '#v': ATTR.VERSION,
              '#g1': ATTR.GSI2PK,
              '#g2': ATTR.GSI2SK,
            },
            ExpressionAttributeValues: {
              ':failed': 'failed',
              ':pending': 'pending',
              ':code': 'timeout',
              ':now': ctx.today.toISOString(),
              ':one': 1,
            },
          }),
        );
        const sub = pk.slice('USER#'.length);
        await client.send(
          new DeleteCommand({
            TableName: ctx.table,
            Key: keys.exportGate(sub),
          }),
        );
        await audit(ctx, {
          action: AuditAction.EXPORT_FAILED,
          targetType: 'user',
          targetId: sub,
          reason: 'timeout',
        });
        failed += 1;
      } catch (error) {
        if (!isConditionFailure(error)) {
          logger.error('stuck export update failed', { errorName: errorName(error) });
        }
      }
    }
    startKey = page.LastEvaluatedKey;
  } while (startKey !== undefined);
  return failed;
}

/**
 * CL-29 / AP-93: resumes the 006 delete of documents stuck in `deleting` (GSI2 `DOCDELETE`, older than 1 h, at most 100
 * per run, one page). GSI2 is KEYS_ONLY: each hit is read with a strongly consistent `GetItem`, skipped unless it is still
 * `deleting`, then resumed from its `deleteStep` (every step is conditional, so concurrent resumes are safe).
 */
async function reconcileStuckDocuments(ctx: Ctx): Promise<number> {
  const cutoff = new Date(ctx.today.getTime() - DOC_DELETE_AFTER_MS).toISOString();
  const page = await getDocClient().send(
    new QueryCommand({
      TableName: ctx.table,
      IndexName: MAIN_INDEX.GSI2,
      KeyConditionExpression: '#pk = :pk AND #sk < :cutoff',
      ExpressionAttributeNames: { '#pk': ATTR.GSI2PK, '#sk': ATTR.GSI2SK },
      ExpressionAttributeValues: { ':pk': 'DOCDELETE', ':cutoff': cutoff },
      Limit: DOC_DELETE_MAX_PER_RUN,
    }),
  );
  let count = 0;
  for (const hit of page.Items ?? []) {
    if (ctx.timeUp()) break;
    const pk = String(hit[ATTR.PK]);
    if (!pk.startsWith('USER#')) continue;
    const sub = pk.slice('USER#'.length);
    try {
      const item = await getItem(ctx, { PK: pk, SK: String(hit[ATTR.SK]) });
      if (item?.status !== 'deleting' || item.ownerId !== sub) continue;
      await resumeDeletion(sub, item, ctx.timeUp);
      count += 1;
    } catch (error) {
      if (error instanceof ServiceUnavailableError) break; // budget spent: the next run resumes
      logger.error('document delete reconcile failed', { errorName: errorName(error) });
    }
  }
  logger.info('DocumentDeleteReconciled', { event: 'DocumentDeleteReconciled', count });
  return count;
}

export async function reconcilePhase(ctx: Ctx): Promise<PhaseOutcome> {
  const out: PhaseOutcome = {
    phase: 'reconcile',
    restarted: 0,
    ok: 0,
    failed: 0,
    exportsFailed: 0,
    documentsReconciled: 0,
  };
  const cutoff = new Date(ctx.today.getTime() - RECONCILE_AFTER_MS).toISOString();
  let startKey: Item | undefined;
  do {
    const out2 = await getDocClient().send(
      new QueryCommand({
        TableName: ctx.table,
        IndexName: MAIN_INDEX.GSI2,
        KeyConditionExpression: '#pk = :pk AND #sk < :cutoff',
        ExpressionAttributeNames: { '#pk': ATTR.GSI2PK, '#sk': ATTR.GSI2SK },
        ExpressionAttributeValues: { ':pk': 'PURGEPENDING', ':cutoff': cutoff },
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of out2.Items ?? []) {
      try {
        const evidence = await getItem(ctx, {
          PK: String(item[ATTR.PK]),
          SK: String(item[ATTR.SK]),
        });
        if (evidence?.pendingSub === undefined) continue;
        const result = await restartPurge(ctx, evidence);
        out[result] = (out[result] as number) + 1;
      } catch (error) {
        out.failed = (out.failed as number) + 1;
        logger.error('purge reconcile failed', { errorName: errorName(error) });
      }
    }
    startKey = out2.LastEvaluatedKey;
  } while (startKey !== undefined);
  try {
    const pets = await reconcilePetPurges(ctx);
    out.petsRestarted = pets.restarted;
    out.failed = (out.failed as number) + pets.failed;
  } catch (error) {
    logger.error('pet purge reconcile query failed', { errorName: errorName(error) });
  }
  try {
    out.exportsFailed = await failStuckExports(ctx);
  } catch (error) {
    logger.error('export reconcile failed', { errorName: errorName(error) });
  }
  try {
    out.documentsReconciled = await reconcileStuckDocuments(ctx);
  } catch (error) {
    logger.error('document delete reconcile query failed', { errorName: errorName(error) });
  }
  if (!ctx.asOf) {
    await setWatermark(ctx, 'reconcile', {
      runAt: ctx.today.toISOString(),
      restarted: out.restarted,
      exportsFailed: out.exportsFailed,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Phase 4: legal material-version campaign (CL-04, F-05)
// ---------------------------------------------------------------------------

const DOC_LABEL: Record<Lang, Partial<Record<LegalDocType, string>>> = {
  fr: { terms: 'conditions d’utilisation', privacy: 'règles de confidentialité' },
  en: { terms: 'Terms of Service', privacy: 'Privacy Policy' },
};

export const campaignWatermarkName = (type: string, seq: number): string =>
  `legal-notice#${type}#${String(seq).padStart(4, '0')}`;

/** 37 `INACTIVE#` month buckets ending at the start month, then 31 `PURGEDUE#` date buckets. */
export function campaignBuckets(startedAt: Date): string[] {
  const buckets: string[] = [];
  for (let i = CAMPAIGN_INACTIVE_MONTHS - 1; i >= 0; i--) {
    buckets.push(`INACTIVE#${ym(subtractMonths(startedAt, i))}`);
  }
  for (let i = 0; i <= ACCOUNT_CONSTANTS.inactivityNoticeDays; i++)
    buckets.push(`PURGEDUE#${ymd(addDays(startedAt, i))}`);
  return buckets;
}

export async function legalCampaignPhase(ctx: Ctx): Promise<PhaseOutcome> {
  const out: PhaseOutcome = {
    phase: 'legal-campaign',
    campaigns: 0,
    sent: 0,
    skipped: 0,
    failed: 0,
  };
  const due = ctx
    .manifest()
    .filter(
      (e) =>
        (e.docType === 'terms' || e.docType === 'privacy') &&
        e.material &&
        e.seq > BASELINE_SEQ &&
        Date.parse(e.effectiveAt) <= ctx.today.getTime(),
    )
    .sort((a, b) => a.effectiveAt.localeCompare(b.effectiveAt) || a.seq - b.seq);
  let remaining = ACCOUNT_CONSTANTS.campaignBatchSize;

  for (const entry of due) {
    const name = campaignWatermarkName(entry.docType, entry.seq);
    const state = await getItem(ctx, wmKey(name));
    if (state?.completedAt !== undefined) continue;
    out.campaigns = (out.campaigns as number) + 1;
    const startedAt =
      typeof state?.startedAt === 'string' ? state.startedAt : ctx.today.toISOString();
    const buckets = campaignBuckets(new Date(startedAt));
    const savedBucket = typeof state?.bucket === 'string' ? buckets.indexOf(state.bucket) : -1;
    let sent = typeof state?.sent === 'number' ? state.sent : 0;
    let skipped = typeof state?.skipped === 'number' ? state.skipped : 0;
    let lastKey = savedBucket >= 0 ? (state?.lastKey as Item | undefined) : undefined;

    for (let b = Math.max(savedBucket, 0); b < buckets.length; b++) {
      const bucket = buckets[b]!;
      do {
        if (remaining <= 0) {
          out.stopped = 'cap';
          return out;
        }
        if (ctx.timeUp()) {
          out.stopped = 'budget';
          return out;
        }
        const page = await queryBucket(
          ctx,
          bucket,
          lastKey,
          Math.min(CAMPAIGN_PAGE_SIZE, remaining),
        );
        let pageSent = 0;
        let pageSkipped = 0;
        for (const item of page.items) {
          const result = await notifyOne(ctx, subOf(item), entry);
          await ctx.sleep(CAMPAIGN_PACE_MS);
          if (result === 'sent') {
            pageSent += 1;
          } else {
            pageSkipped += 1;
            if (result === 'failed') out.failed = (out.failed as number) + 1;
          }
        }
        remaining -= page.items.length;
        sent += pageSent;
        skipped += pageSkipped;
        out.sent = (out.sent as number) + pageSent;
        out.skipped = (out.skipped as number) + pageSkipped;
        lastKey = page.lastKey;
        await setWatermark(
          ctx,
          name,
          {
            startedAt,
            // A finished bucket saves the NEXT one, so a stop at a bucket end never re-walks it.
            bucket: lastKey === undefined ? (buckets[b + 1] ?? bucket) : bucket,
            sent,
            skipped,
            ...(lastKey !== undefined && { lastKey }),
          },
          lastKey === undefined ? ['lastKey'] : [],
        );
        await audit(ctx, {
          action: AuditAction.LEGAL_NOTICE_SENT,
          targetType: 'legal',
          targetId: `${entry.docType}-${String(entry.seq).padStart(4, '0')}`,
          reason: `bucket=${bucket} sent=${pageSent} skipped=${pageSkipped}`,
        });
      } while (lastKey !== undefined);
    }
    await setWatermark(ctx, name, { completedAt: ctx.today.toISOString() }, ['lastKey']);
  }
  return out;
}

const releaseMarker = async (ctx: Ctx, marker?: { PK: string; SK: string }): Promise<void> => {
  if (marker) {
    await getDocClient().send(new DeleteCommand({ TableName: ctx.table, Key: marker }));
  }
};

async function notifyOne(
  ctx: Ctx,
  sub: string,
  entry: LegalManifestEntry,
): Promise<'sent' | 'skipped' | 'failed'> {
  let marker: { PK: string; SK: string } | undefined;
  try {
    const profile = await getItem(ctx, keys.userProfile(sub));
    if (profile?.status !== 'active') return 'skipped';
    const email = await ctx.getEmail(sub);
    if (email === undefined) return 'skipped';
    const lang = langOf(profile.language);
    // Idempotency per user + campaign: a user who moved bucket (sign-in) is never mailed twice.
    const claim = keys.legalNotice(sub, entry.docType, entry.seq);
    try {
      await getDocClient().send(
        new PutCommand({
          TableName: ctx.table,
          Item: {
            ...claim,
            [ATTR.ENTITY_TYPE]: 'LegalNoticeMarker',
            sentAt: ctx.today.toISOString(),
          },
          ConditionExpression: 'attribute_not_exists(PK)',
        }),
      );
      marker = claim;
    } catch (error) {
      if (isConditionFailure(error)) return 'skipped';
      throw error;
    }
    const outcome = await ctx.mailer.send({
      to: email,
      template: 'legalMaterialUpdate',
      lang,
      params: {
        document: DOC_LABEL[lang][entry.docType] ?? entry.docType,
        version: entry.versionLabel,
        date: emailDateTime(new Date(entry.effectiveAt), lang, profile.timeZone),
      },
    });
    if (outcome === 'sent') return 'sent';
    await releaseMarker(ctx, marker);
    return outcome === 'failed' ? 'failed' : 'skipped';
  } catch (error) {
    logger.error('legal notice failed', { errorName: errorName(error) });
    await releaseMarker(ctx, marker).catch(() => undefined);
    return 'failed';
  }
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

const PHASE_RUNNERS: Record<JobPhase, (ctx: Ctx) => Promise<PhaseOutcome>> = {
  'inactivity-warn': inactivityWarnPhase,
  'inactivity-purge': inactivityPurgePhase,
  reconcile: reconcilePhase,
  'legal-campaign': legalCampaignPhase,
};

export async function runAccountJobs(
  event: JobEvent = {},
  deps: JobDeps = {},
): Promise<PhaseOutcome[]> {
  const env = deps.env ?? process.env;
  const real = (deps.now ?? (() => new Date()))();
  let today = real;
  if (event.asOf !== undefined) {
    if (env.ALLOW_CLOCK_OVERRIDE !== 'true') {
      logger.warn('clock override refused');
      throw new Error('CLOCK_OVERRIDE_NOT_ALLOWED');
    }
    today = new Date(event.asOf);
    if (Number.isNaN(today.getTime())) throw new Error('INVALID_AS_OF');
  }
  const clock = deps.clock ?? Date.now;
  const started = clock();
  const budget = deps.budgetMs ?? TIME_BUDGET_MS;
  const ctx: Ctx = {
    today,
    asOf: event.asOf !== undefined,
    table: mainTableName(),
    correlationId: deps.correlationId ?? `account-jobs-${real.toISOString()}`,
    timeUp: () => clock() - started >= budget,
    sleep: deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    mailer: deps.mailer ?? getMailer(),
    getEmail: deps.getEmail ?? getCognitoEmail,
    startDeletion: deps.startDeletion ?? startAccountDeletion,
    describePurge: deps.describePurge ?? describePurgeExecution,
    startPurge: deps.startPurge ?? startPurgeExecution,
    describePetPurge: deps.describePetPurge ?? describePetPurgeExecution,
    startPetPurge: deps.startPetPurge ?? startPetPurgeExecution,
    manifest: deps.manifest ?? getManifest,
    audit: deps.audit ?? ((input) => writeAudit(input, { bestEffort: true })),
  };
  const phases = event.phase === undefined || event.phase === 'all' ? JOB_PHASES : [event.phase];
  const outcomes: PhaseOutcome[] = [];
  let errors = 0;
  for (const phase of phases) {
    try {
      const outcome = await PHASE_RUNNERS[phase](ctx);
      outcomes.push(outcome);
      logger.info('account-jobs phase done', { ...outcome });
    } catch (error) {
      errors += 1;
      outcomes.push({ phase, error: errorName(error) });
      logger.error('account-jobs phase failed', { phase, errorName: errorName(error) });
    }
  }
  if (errors > 0) throw new Error('ACCOUNT_JOBS_PHASE_FAILED');
  return outcomes;
}

export const handler = (event: JobEvent): Promise<PhaseOutcome[]> => runAccountJobs(event);
