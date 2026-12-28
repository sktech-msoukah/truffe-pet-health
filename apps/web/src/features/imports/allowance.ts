// Import allowance of 008 (D15, CL-01) [US-050] [US-067] [FR-148] [FR-149]: one hook for the wizard, the dashboard
// and the entry points. Always fresh (`staleTime` 0, refetch on window focus); a 409 `LIMIT_REACHED` from the 007
// import routes is mapped to the same shape so every screen shows the same texts.
import { ImportAllowanceSchema, type ImportAllowance } from '@truffe-pet-health/shared/api/imports';
import { IMPORT_LIMITS } from '@truffe-pet-health/shared/imports/limits';
import {
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { ApiClientError, apiRequest } from '../../api/client.ts';

export type { ImportAllowance };

export const allowanceKeys = { all: ['imports', 'allowance'] as const };

export function fetchImportAllowance(signal?: AbortSignal): Promise<ImportAllowance> {
  return apiRequest('/v1/me/import-allowance', {
    schema: ImportAllowanceSchema,
    ...(signal ? { signal } : {}),
  });
}

/** `monthly_imports`: no import left this month. `ai_spend_cap`: AI paused for everybody until `resumesOn`. */
export type AllowanceBlock = 'monthly_imports' | 'ai_spend_cap';

/** Why a new import cannot start now, or `null` (the paused state wins over the empty quota). */
export function allowanceBlock(allowance: ImportAllowance | undefined): AllowanceBlock | null {
  if (!allowance) return null;
  if (allowance.aiPaused) return 'ai_spend_cap';
  return allowance.remaining <= 0 ? 'monthly_imports' : null;
}

/** First day of the next month (UTC) as `YYYY-MM-DD`: the fallback reset date when nothing better is known. */
function nextMonthStart(now: Date): string {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return next.toISOString().slice(0, 10);
}

/**
 * Maps a 409 `LIMIT_REACHED` of `monthly_imports` or `ai_spend_cap` to the allowance shape. Returns `undefined` for
 * any other error. `previous` (the cached allowance) supplies the fields the 409 does not carry.
 */
export function allowanceFromLimitError(
  error: unknown,
  previous?: ImportAllowance,
  now: Date = new Date(),
): ImportAllowance | undefined {
  if (!(error instanceof ApiClientError) || error.status !== 409 || error.code !== 'LIMIT_REACHED')
    return undefined;
  const d = error.details ?? {};
  const limits = previous?.limits ?? {
    maxFiles: IMPORT_LIMITS.maxFiles,
    maxPages: IMPORT_LIMITS.maxPagesTotal,
  };
  const date = (v: unknown): string | undefined =>
    typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined;
  const int = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;
  if (d.limit === 'monthly_imports') {
    const max = int(d.max) ?? previous?.monthlyQuota ?? 1;
    return {
      monthlyQuota: Math.max(1, max),
      used: int(d.used) ?? max,
      remaining: 0,
      resetsOn: date(d.resetsOn) ?? previous?.resetsOn ?? nextMonthStart(now),
      aiPaused: false,
      pause: null,
      limits,
    };
  }
  if (d.limit === 'ai_spend_cap') {
    const resumesOn = date(d.resumesOn);
    return {
      monthlyQuota: previous?.monthlyQuota ?? 1,
      used: previous?.used ?? 0,
      remaining: previous?.remaining ?? 0,
      resetsOn: previous?.resetsOn ?? resumesOn ?? nextMonthStart(now),
      aiPaused: true,
      pause: { reason: 'spend_cap', ...(resumesOn ? { resumesOn } : {}) },
      limits,
    };
  }
  return undefined;
}

/** Puts the allowance implied by a 409 into the cache; returns true when `error` was an allowance 409. */
export function applyAllowanceError(queryClient: QueryClient, error: unknown): boolean {
  const mapped = allowanceFromLimitError(
    error,
    queryClient.getQueryData<ImportAllowance>(allowanceKeys.all),
  );
  if (!mapped) return false;
  queryClient.setQueryData(allowanceKeys.all, mapped);
  return true;
}

/** `GET /v1/me/import-allowance`, never stale, refetched when the window regains focus. */
export function useImportAllowance(enabled = true): UseQueryResult<ImportAllowance> {
  return useQuery({
    queryKey: allowanceKeys.all,
    queryFn: ({ signal }) => fetchImportAllowance(signal),
    staleTime: 0,
    refetchOnWindowFocus: true,
    enabled,
  });
}

/** Same as `applyAllowanceError` bound to the provider's client, for event handlers. */
export function useApplyAllowanceError(): (error: unknown) => boolean {
  const queryClient = useQueryClient();
  return (error) => applyAllowanceError(queryClient, error);
}
