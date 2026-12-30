// Rabies rules data layer of 009 (D15) [US-051] [US-055] [FR-152] [FR-168]: the rabies status of a pet for a date
// (owner, computed on read, never cached beyond the session) and the public "Rules and sources" page (no sign-in).
import {
  PublicRulesSchema,
  RabiesStatusSchema,
  type PublicRules,
  type RabiesStatus,
} from '@truffe-pet-health/shared/api/rules';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { apiRequest } from '../api/client.ts';

export type { PublicRules, RabiesStatus };

export type PublicRulesLang = 'fr' | 'en';

export const rabiesKeys = {
  all: ['rabies'] as const,
  /** `date` undefined = today in the owner's time zone (server side). */
  status: (petId: string, date?: string) => ['rabies', 'status', petId, date ?? null] as const,
  forPet: (petId: string) => ['rabies', 'status', petId] as const,
};

export const publicRulesKeys = {
  all: ['public-rules'] as const,
  lang: (lang: PublicRulesLang) => ['public-rules', lang] as const,
};

export function fetchRabiesStatus(
  petId: string,
  date?: string,
  signal?: AbortSignal,
): Promise<RabiesStatus> {
  const search = date ? `?${new URLSearchParams({ date }).toString()}` : '';
  return apiRequest(`/v1/pets/${encodeURIComponent(petId)}/rabies-status${search}`, {
    schema: RabiesStatusSchema,
    ...(signal ? { signal } : {}),
  });
}

export function fetchPublicRules(
  lang: PublicRulesLang,
  signal?: AbortSignal,
): Promise<PublicRules> {
  return apiRequest(`/v1/public/rules?${new URLSearchParams({ lang }).toString()}`, {
    schema: PublicRulesSchema,
    anonymous: true,
    ...(signal ? { signal } : {}),
  });
}

/** The status of a pet on `date` (default today). A date change is a new query; the previous answer is not shown. */
export function useRabiesStatus(
  petId: string | undefined,
  date?: string,
  enabled = true,
): UseQueryResult<RabiesStatus> {
  return useQuery({
    queryKey: rabiesKeys.status(petId ?? '', date),
    queryFn: ({ signal }) => fetchRabiesStatus(petId ?? '', date, signal),
    enabled: enabled && petId !== undefined,
  });
}

export function usePublicRules(lang: PublicRulesLang): UseQueryResult<PublicRules> {
  return useQuery({
    queryKey: publicRulesKeys.lang(lang),
    queryFn: ({ signal }) => fetchPublicRules(lang, signal),
    staleTime: 5 * 60_000,
  });
}
