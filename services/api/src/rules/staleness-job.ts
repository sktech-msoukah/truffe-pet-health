// `rules-staleness-job` (daily; 009 CL-23, plan D13, data-model 009 AP-72) [FR-205] [US-069] [NFR-028].
// Finds the rules of the version in force that are due for re-verification (effective last-verified date + 6 months
// <= today in Europe/Paris; no date = due) and writes one `rules_stale` notification per member of the rules-editor
// Cognito group through the single 004 writer. Idempotent by construction: `at` is derived from data (00:00 Paris of
// the latest due day of the stale set, never the clock) and `dedupeKey` lists `code@date` of every stale rule, so a
// re-run writes nothing new and a second rule falling due produces a new key (a new notification listing both).
// Nothing published -> no-op. No member -> `RulesStaleNoRecipient`. `ListUsersInGroup` returns emails: only `sub` is
// kept and the response is never logged. Dev only: `event.asOf` replaces the clock when `ALLOW_CLOCK_OVERRIDE=true`.
import {
  CognitoIdentityProviderClient,
  ListUsersInGroupCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  DUE_MONTHS,
  PARIS_ZONE,
  addMonths,
  effectiveLastVerified,
  isDue,
  localDateOfInstant,
  todayInZone,
  type RuleCode,
} from '@truffe-pet-health/rules-engine';
import type { STAFF_GROUPS } from '@truffe-pet-health/shared/api/whoami';
import { RULES_PACK_ID } from '@truffe-pet-health/shared/rules/limits';
import { localToUtc } from '@truffe-pet-health/shared/time/zone';
import { logger } from '../platform/logger.ts';
import { writeNotification } from '../notifications/write.ts';
import { loadContent, readCatalog, selectForDate, verificationDates } from './catalog.ts';

export const STALENESS_REGISTERED_MARKER = 'rules.staleness-registered';
export const registerStalenessJob = (): string => STALENESS_REGISTERED_MARKER;
registerStalenessJob();

export const STALE_NOTIFICATION_TYPE = 'rules_stale';
export const STALE_TITLE_KEY = 'notifications.rulesStale.title';
export const STALE_LINK = '/admin/rules';
/** The notified group, by name (never by its index in `STAFF_GROUPS`). */
const DEFAULT_GROUP = 'rules-editor' satisfies (typeof STAFF_GROUPS)[number];
const MISSING = 'missing';

export interface StalenessEvent {
  /** ISO instant replacing the clock (dev only, `ALLOW_CLOCK_OVERRIDE=true`). */
  asOf?: string;
}

export interface StalenessOutcome {
  published: boolean;
  versionId?: string;
  /** Rules due for re-verification. */
  stale: number;
  recipients: number;
  written: number;
}

export interface StaleRule {
  code: RuleCode;
  /** Effective last-verified date, `null` = missing. */
  date: string | null;
  /** Day the rule fell due. */
  dueDay: string;
}

export interface StalenessDeps {
  now?: () => Date;
  cognito?: Pick<CognitoIdentityProviderClient, 'send'>;
}

let defaultCognito: CognitoIdentityProviderClient | undefined;
const cognito = (): CognitoIdentityProviderClient =>
  (defaultCognito ??= new CognitoIdentityProviderClient({}));

/** The `sub` of every member of the group, all pages. Emails and the other attributes are dropped on the spot. */
export async function listGroupSubs(
  client: Pick<CognitoIdentityProviderClient, 'send'>,
  userPoolId: string,
  groupName: string,
): Promise<string[]> {
  const subs = new Set<string>();
  let token: string | undefined;
  do {
    const out = await client.send(
      new ListUsersInGroupCommand({
        UserPoolId: userPoolId,
        GroupName: groupName,
        ...(token === undefined ? {} : { NextToken: token }),
      }),
    );
    for (const user of out.Users ?? []) {
      const sub = user.Attributes?.find((a) => a.Name === 'sub')?.Value;
      if (sub !== undefined && sub !== '') subs.add(sub);
    }
    token = out.NextToken;
  } while (token !== undefined && token !== '');
  return [...subs];
}

/** Rules of a version due on `today`, sorted by code. */
export function dueRules(
  content: Parameters<typeof effectiveLastVerified>[0]['content'],
  verifications: Parameters<typeof effectiveLastVerified>[0]['verifications'],
  publishedDay: string,
  today: string,
): StaleRule[] {
  const out: StaleRule[] = [];
  for (const code of Object.keys(content.rules).sort() as RuleCode[]) {
    const date = effectiveLastVerified({ content, verifications }, code);
    if (!isDue(date, today)) continue;
    out.push({ code, date, dueDay: date === null ? publishedDay : addMonths(date, DUE_MONTHS) });
  }
  return out;
}

const envOr = (name: string, fallback: string): string => {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
};

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};

export async function runStalenessJob(
  event: StalenessEvent = {},
  deps: StalenessDeps = {},
): Promise<StalenessOutcome> {
  const override =
    process.env.ALLOW_CLOCK_OVERRIDE === 'true' && event.asOf !== undefined
      ? new Date(event.asOf)
      : undefined;
  const now = override ?? (deps.now ?? (() => new Date()))();
  const today = todayInZone(PARIS_ZONE, now);
  const packId = envOr('RULES_PACK_ID', RULES_PACK_ID);

  const catalog = await readCatalog({ packId });
  const selected = selectForDate(catalog, today, today);
  if (selected === null) {
    logger.info('RulesStalenessChecked', { packId, published: false, stale: 0 });
    return { published: false, stale: 0, recipients: 0, written: 0 };
  }
  const { versionId, publishedAt } = selected.entry;
  const content = await loadContent(selected.entry, packId);
  const stale = dueRules(
    content,
    verificationDates(catalog, versionId),
    localDateOfInstant(publishedAt, PARIS_ZONE),
    today,
  );
  if (stale.length === 0) {
    logger.info('RulesStalenessChecked', { packId, versionId, published: true, stale: 0 });
    return { published: true, versionId, stale: 0, recipients: 0, written: 0 };
  }

  const latestDue = stale.reduce((m, r) => (r.dueDay > m ? r.dueDay : m), stale[0]!.dueDay);
  const at = localToUtc(latestDue, '00:00', PARIS_ZONE).toISOString();
  const dedupeKey = `rules-stale#${packId}#${versionId}#${stale
    .map((r) => `${r.code}@${r.date ?? MISSING}`)
    .join('|')}`;
  const params = {
    count: stale.length,
    rules: stale.map((r) => r.code).join(', '),
    version: versionId,
  };

  const subs = await listGroupSubs(
    deps.cognito ?? cognito(),
    requireEnv('USER_POOL_ID'),
    envOr('RULES_EDITOR_GROUP', DEFAULT_GROUP),
  );
  if (subs.length === 0) {
    logger.warn('RulesStaleNoRecipient', { packId, versionId, stale: stale.length });
    logger.info('RulesStalenessChecked', {
      packId,
      versionId,
      published: true,
      stale: stale.length,
      recipients: 0,
      written: 0,
    });
    return { published: true, versionId, stale: stale.length, recipients: 0, written: 0 };
  }

  let written = 0;
  let failed = 0;
  for (const sub of subs) {
    try {
      const res = await writeNotification({
        sub,
        type: STALE_NOTIFICATION_TYPE,
        at,
        dedupeKey,
        titleKey: STALE_TITLE_KEY,
        params,
        link: STALE_LINK,
      });
      if (res.created) written += 1;
    } catch (err) {
      failed += 1;
      logger.error('RulesStaleNotificationFailed', {
        errorName: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
  // CL-23: one line after the notifications, so the runbook reads "notified N editors" from it.
  logger.info('RulesStalenessChecked', {
    packId,
    versionId,
    published: true,
    stale: stale.length,
    recipients: subs.length,
    written,
    failed,
  });
  // Writes are idempotent: failing the run lets the scheduler retry the members that were missed.
  if (failed > 0) throw new Error(`rules staleness: ${failed} notification(s) not written`);
  return { published: true, versionId, stale: stale.length, recipients: subs.length, written };
}

export const handler = (event: StalenessEvent): Promise<StalenessOutcome> => runStalenessJob(event);
