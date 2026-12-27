// Helpers shared by the import routes (T018, reused by T019 and T020) [FR-123] [FR-126] [NFR-010] [NFR-011].
// Injected clock, deploy-config readers (env set by the CDK), `Idempotency-Key` parsing, 503 `Retry-After` mapping and the
// ownership read of an import (missing, foreign, expired and discarded are all 404: no oracle, CL-01).
import { IdempotencyKeyHeaderSchema } from '@truffe-pet-health/shared/api/idempotency';
import { PROMPT_VERSION } from '@truffe-pet-health/shared/imports/extraction';
import type { HttpResponse } from '../../platform/http.ts';
import { errorResponse } from '../../platform/http.ts';
import { NotFoundError, ServiceUnavailableError } from '../../platform/errors.ts';
import { validationFailed } from '../../platform/middleware/validate.ts';
import { getImportDetail, type ImportDetail } from '../repository.ts';

// ---------------------------------------------------------------------------
// Clock (module setter, handlers keep one argument)
// ---------------------------------------------------------------------------

let clock: () => Date = () => new Date();

/** Current time of the import routes. */
export const importsNow = (): Date => clock();

/** Tests only: pass `undefined` to restore the system clock. */
export const setImportsClock = (fn: (() => Date) | undefined): void => {
  clock = fn ?? (() => new Date());
};

// ---------------------------------------------------------------------------
// Deploy config (env vars set by CDK from `infra/config`, plan "Configuration")
// ---------------------------------------------------------------------------

const nonEmpty = (raw: string | undefined): string | undefined => {
  const t = raw?.trim();
  return t === undefined || t === '' ? undefined : t;
};

const positiveInt = (raw: string | undefined, fallback: number): number => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

/** `imports.monthlyImportQuota` (env `IMPORTS_MONTHLY_QUOTA`; prod default 20, dev config 500). */
export const monthlyImportQuota = (): number => positiveInt(process.env.IMPORTS_MONTHLY_QUOTA, 20);

/** `ai.defaultModelId` (env `AI_DEFAULT_MODEL_ID`), pinned on the import at submit (CL-31). */
export const defaultModelId = (): string =>
  nonEmpty(process.env.AI_DEFAULT_MODEL_ID) ?? 'eu.amazon.nova-lite-v1:0';

/** Hash of the deploy `ai` block (env `AI_CONFIG_VERSION`), pinned on the import. */
export const aiConfigVersion = (): string => nonEmpty(process.env.AI_CONFIG_VERSION) ?? 'c0';

export const pinnedPromptVersion = (): string => PROMPT_VERSION;

// ---------------------------------------------------------------------------
// Request helpers
// ---------------------------------------------------------------------------

/** The `Idempotency-Key` header (required: 400 on the header otherwise, as in 006). */
export const idempotencyKeyOf = (headers: Record<string, string | undefined>): string => {
  const raw = headers['idempotency-key'] ?? headers['Idempotency-Key'];
  const parsed = IdempotencyKeyHeaderSchema.safeParse(raw);
  if (!parsed.success) {
    throw validationFailed([
      {
        path: ['header', 'Idempotency-Key'],
        code: raw === undefined ? 'required' : 'invalid_format',
      },
    ]);
  }
  return parsed.data;
};

export const NO_STORE_HEADERS = { 'cache-control': 'no-store' } as const;

/**
 * A 503 response with `Retry-After` for a thrown `ServiceUnavailableError`, else `undefined` (the caller rethrows).
 * `retryAfter` comes from `details.retryAfter` (seconds), default 2.
 */
export const unavailableResponse = (
  err: unknown,
  correlationId: string | undefined,
): HttpResponse | undefined => {
  if (!(err instanceof ServiceUnavailableError)) return undefined;
  const retryAfter = Number(err.details?.retryAfter);
  return errorResponse(503, err.toApiError(), {
    correlationId,
    headers: {
      'retry-after': String(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 2),
    },
  });
};

/** Wraps an unexpected infrastructure failure of a retryable step (S3, trigger) as a 503 with `Retry-After`. */
export const asUnavailable = (err: unknown, retryAfter = 2): Error =>
  err instanceof ServiceUnavailableError
    ? err
    : new ServiceUnavailableError({ details: { retryAfter }, cause: err });

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/**
 * META + FILE# of an import of `sub`, strongly consistent. Missing, foreign, expired and `discarded` (tombstone) are all
 * `NotFoundError`.
 */
export async function loadImportDetail(
  sub: string,
  importId: string,
  now: Date,
): Promise<ImportDetail> {
  const detail = await getImportDetail(sub, importId, { consistent: true, now });
  if (detail === undefined || detail.meta.status === 'discarded') throw new NotFoundError();
  return detail;
}
