// Import allowance and AI pause (008 CL-01, CL-02, CL-04; plan D5, D6) [FR-148] [FR-149] [FR-197] [NFR-010].
// `computeAllowance` is pure over the strongly consistent reads (`PROFILE.timeZone`, `QUOTA#<month>`, `CONFIG#ai`,
// `AISPEND#<utc month>`): `readAllowanceInputs` does the reads (the profile first, then the other three in parallel, one
// round trip each). `assertCanStartAi` throws the 409s of CL-02 / CL-04; the quota reservation of 007 (a conditional `ADD`)
// stays the only authoritative quota check, these refusals are the fast path and the message source.
// Months: the quota month and `resetsOn` follow the owner's time zone, the spend month and `resumesOn` are UTC.
// Not read by any manual-entry route (CL-03).
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import type { FileLimits } from '@truffe-pet-health/shared/ai/config';
import type { ImportAllowance } from '@truffe-pet-health/shared/api/imports';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { readAiRuntimeConfig, type AiRuntimeConfig } from '../ai-config/read.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { LimitReachedError } from '../platform/errors.ts';
import { readOwnerContext, type OwnerContext } from '../platform/owner-context.ts';
import { getQuotaUsage, quotaMonthOf, type QuotaUsage } from './quota.ts';

/** First day (`YYYY-MM-DD`) of the month after `month` (`YYYY-MM`). 2026-12 gives 2027-01-01. */
export function firstDayOfNextMonth(month: string): string {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (m === null) throw new TypeError('invalid month');
  const year = Number(m[1]);
  const next = Number(m[2]) + 1;
  const [y, mm] = next > 12 ? [year + 1, 1] : [year, next];
  return `${String(y).padStart(4, '0')}-${String(mm).padStart(2, '0')}-01`;
}

/** `YYYY-MM` of an instant in UTC (the month of the spend counter, 007 `monthOf`). */
export const utcMonthOf = (now: Date): string => now.toISOString().slice(0, 7);

/** First day of the next quota month in the owner's zone. */
export const resetsOnOf = (timeZone: string, now: Date): string =>
  firstDayOfNextMonth(quotaMonthOf(timeZone, now));

/** First day of the next UTC month. */
export const resumesOnOf = (now: Date): string => firstDayOfNextMonth(utcMonthOf(now));

export interface AllowanceInputs {
  owner: OwnerContext;
  config: AiRuntimeConfig;
  usage: QuotaUsage;
  /** `AISPEND#<utc month>.spentMicroUsd` (0 when absent). */
  spentMicroUsd: number;
  now: Date;
}

/** Strongly consistent `GetItem AISPEND#<utc month>/TOTAL` (never cached; the worker guard uses its own cache). */
export async function readSpentConsistent(now: Date): Promise<number> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.aiSpend(utcMonthOf(now)),
      ConsistentRead: true,
    }),
  );
  const raw = (out.Item as { spentMicroUsd?: unknown } | undefined)?.spentMicroUsd;
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0;
}

/**
 * The reads of one request: the owner context (unless the route already has it) and the configuration (idem), then `QUOTA#`, `CONFIG#ai` and `AISPEND#`
 * in parallel. All strongly consistent, none cached (SC-008-002).
 */
export async function readAllowanceInputs(
  sub: string,
  now: Date,
  known: { owner?: OwnerContext; config?: AiRuntimeConfig } = {},
): Promise<AllowanceInputs> {
  const owner = known.owner ?? (await readOwnerContext(sub));
  const month = quotaMonthOf(owner.timeZone, now);
  const [usage, config, spentMicroUsd] = await Promise.all([
    getQuotaUsage(sub, month, true),
    known.config ?? readAiRuntimeConfig({ consistent: true }),
    readSpentConsistent(now),
  ]);
  return { owner, config, usage, spentMicroUsd, now };
}

/** Pause state: spent >= cap (a cap of 0 pauses at once and has no resume date). */
export function pauseOf(
  config: Pick<AiRuntimeConfig, 'spendCapMicroUsd'>,
  spentMicroUsd: number,
  now: Date,
): ImportAllowance['pause'] {
  if (spentMicroUsd < config.spendCapMicroUsd) return null;
  return config.spendCapMicroUsd > 0
    ? { reason: 'spend_cap', resumesOn: resumesOnOf(now) }
    : { reason: 'spend_cap' };
}

/** `GET /v1/me/import-allowance` body (CL-01). */
export function computeAllowance(input: AllowanceInputs): ImportAllowance {
  const { config, usage, now } = input;
  const used = usage.importsCounted;
  const pause = pauseOf(config, input.spentMicroUsd, now);
  return {
    monthlyQuota: config.monthlyImportQuota,
    used,
    remaining: Math.max(0, config.monthlyImportQuota - used),
    resetsOn: resetsOnOf(input.owner.timeZone, now),
    aiPaused: pause !== null,
    pause,
    limits: configuredLimits(config),
  };
}

export const configuredLimits = (config: Pick<AiRuntimeConfig, 'fileLimits'>): FileLimits => ({
  maxFiles: config.fileLimits.maxFiles,
  maxPages: config.fileLimits.maxPages,
});

/** 409 `LIMIT_REACHED { limit: 'ai_spend_cap', resumesOn? }` while paused (CL-04). */
export function assertAiNotPaused(allowance: Pick<ImportAllowance, 'pause'>): void {
  if (allowance.pause === null) return;
  throw new LimitReachedError({
    details: {
      limit: 'ai_spend_cap',
      ...(allowance.pause.resumesOn !== undefined && { resumesOn: allowance.pause.resumesOn }),
    },
  });
}

/** 409 `LIMIT_REACHED { limit: 'monthly_imports', max, used, resetsOn }` (CL-02). */
export function quotaExceededError(input: {
  max: number;
  used: number;
  resetsOn: string;
}): LimitReachedError {
  return new LimitReachedError({
    details: {
      limit: 'monthly_imports',
      max: input.max,
      used: input.used,
      resetsOn: input.resetsOn,
    },
  });
}

/**
 * Fast refusals before an import starts AI work: the global pause first (it applies to every user and no action of the
 * owner helps), then the monthly quota when `checkQuota` (create; submit and retry leave the quota to the reservation).
 */
export function assertCanStartAi(
  allowance: ImportAllowance,
  options: { checkQuota: boolean } = { checkQuota: true },
): void {
  assertAiNotPaused(allowance);
  if (options.checkQuota && allowance.remaining <= 0) {
    throw quotaExceededError({
      max: allowance.monthlyQuota,
      used: allowance.used,
      resetsOn: allowance.resetsOn,
    });
  }
}
