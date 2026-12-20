// TanStack Query setup and hooks [D13] [US-015] [FR-033]. Keys per resource.
import { SessionResponseSchema, type SessionResponse } from '@truffe-pet-health/shared/api/me';
import { QueryClient, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { ApiClientError, apiRequest } from './client.ts';

export const queryKeys = {
  session: ['me', 'session'] as const,
};

/** Retries transient failures only, never 4xx (a 401 is handled by the client). */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: (count, error) =>
          count < 2 &&
          !(error instanceof ApiClientError && error.status >= 400 && error.status < 500),
      },
    },
  });
}

export function fetchAccountSession(): Promise<SessionResponse> {
  return apiRequest('/v1/me/session', { schema: SessionResponseSchema });
}

/** `GET /v1/me/session`; disabled until the user is signed in. */
export function useSession(enabled = true): UseQueryResult<SessionResponse> {
  return useQuery({
    queryKey: queryKeys.session,
    queryFn: fetchAccountSession,
    enabled,
  });
}
