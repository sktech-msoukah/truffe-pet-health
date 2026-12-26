// Dashboard data layer of 005 [US-018] [US-019] [FR-042..FR-045]: `GET /v1/dashboard`, the home of the signed-in owner.
import {
  DashboardResponseSchema,
  type DashboardResponse,
} from '@truffe-pet-health/shared/api/dashboard';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { apiRequest } from './client.ts';

export const dashboardKeys = {
  all: ['dashboard'] as const,
};

/** Active pets with their summary, needs attention and the next 30 days (CL-16). */
export function useDashboard(enabled = true): UseQueryResult<DashboardResponse> {
  return useQuery({
    queryKey: dashboardKeys.all,
    queryFn: ({ signal }) =>
      apiRequest('/v1/dashboard', { schema: DashboardResponseSchema, signal }),
    enabled,
  });
}
