// Back office AI configuration data layer of 008 (D15) [US-067] [FR-196] [FR-197] [FR-198]: `GET` and `PUT
// /v1/admin/ai-config` (admin role). `If-Match` carries the configuration `version`; a 409 `VERSION_CONFLICT` holds
// the current view in `details.current` (002 conflict dialog).
import { etagOf } from '@truffe-pet-health/shared/api/pets';
import {
  AiConfigViewSchema,
  type AiConfigUpdate,
  type AiConfigView,
} from '@truffe-pet-health/shared/api/ai-config';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { ApiClientError, apiRequest } from '../api/client.ts';

export type { AiConfigUpdate, AiConfigView };

export const aiConfigKeys = { all: ['admin', 'ai-config'] as const };

export function fetchAiConfig(signal?: AbortSignal): Promise<AiConfigView> {
  return apiRequest('/v1/admin/ai-config', {
    schema: AiConfigViewSchema,
    ...(signal ? { signal } : {}),
  });
}

export function putAiConfig(version: number, body: AiConfigUpdate): Promise<AiConfigView> {
  return apiRequest('/v1/admin/ai-config', {
    method: 'PUT',
    body,
    headers: { 'if-match': etagOf(version) },
    schema: AiConfigViewSchema,
  });
}

/** The current configuration carried by a 409 `VERSION_CONFLICT`, or `undefined` for any other error. */
export function aiConfigConflict(error: unknown): AiConfigView | undefined {
  if (!(error instanceof ApiClientError) || error.status !== 409) return undefined;
  if (error.code !== 'VERSION_CONFLICT') return undefined;
  const parsed = AiConfigViewSchema.safeParse(error.details?.current);
  return parsed.success ? parsed.data : undefined;
}

export function useAiConfig(enabled = true): UseQueryResult<AiConfigView> {
  return useQuery({
    queryKey: aiConfigKeys.all,
    queryFn: ({ signal }) => fetchAiConfig(signal),
    enabled,
  });
}

/** Saves with the version the form was loaded from; the answer replaces the cached view. */
export function useSaveAiConfig(): UseMutationResult<
  AiConfigView,
  Error,
  { version: number; body: AiConfigUpdate }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version, body }) => putAiConfig(version, body),
    onSuccess: (view) => queryClient.setQueryData(aiConfigKeys.all, view),
    onError: (error) => {
      const current = aiConfigConflict(error);
      if (current) queryClient.setQueryData(aiConfigKeys.all, current);
    },
  });
}
