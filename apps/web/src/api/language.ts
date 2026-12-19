// `PUT /v1/me/language` [US-015] [FR-033]: persists the account language and refreshes the
// cached session.
import { LanguageRequestSchema, SessionResponseSchema } from '@truffe-pet-health/shared/api/me';
import { type QueryClient } from '@tanstack/react-query';
import { type SupportedLang } from '../i18n/index.ts';
import { apiRequest } from './client.ts';
import { queryKeys } from './queries.ts';

export async function persistAccountLanguage(
  queryClient: QueryClient,
  language: SupportedLang,
): Promise<void> {
  const body = LanguageRequestSchema.parse({ language });
  const session = await apiRequest('/v1/me/language', {
    method: 'PUT',
    body,
    schema: SessionResponseSchema,
  });
  queryClient.setQueryData(queryKeys.session, session);
}
