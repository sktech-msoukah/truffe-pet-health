// Back office metrics read (011) [US-070] [FR-206]: one query per month, no personal data in the answer.
import { MetricsResponseSchema, type MetricsResponse } from '@truffe-pet-health/shared/api/metrics';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { apiRequest } from '../../api/client.ts';

export type { MetricsResponse };

export const metricsKeys = {
  all: ['admin', 'metrics'] as const,
  month: (month: string) => ['admin', 'metrics', month] as const,
};

export function fetchMetrics(month: string, signal?: AbortSignal): Promise<MetricsResponse> {
  return apiRequest(`/v1/admin/metrics?month=${encodeURIComponent(month)}`, {
    schema: MetricsResponseSchema,
    ...(signal ? { signal } : {}),
  });
}

export function useMetrics(month: string): UseQueryResult<MetricsResponse> {
  return useQuery({
    queryKey: metricsKeys.month(month),
    queryFn: ({ signal }) => fetchMetrics(month, signal),
    retry: false,
  });
}

/** Current UTC month `YYYY-MM`. */
export function currentUtcMonth(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

/** The current month and the 12 before it, most recent first (CL-16). */
export function monthOptions(now: Date = new Date()): string[] {
  const out: string[] = [];
  for (let i = 0; i <= 12; i += 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push(d.toISOString().slice(0, 7));
  }
  return out;
}
