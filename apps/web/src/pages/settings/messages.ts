// Error text helpers for the settings forms [FR-002] [NFR-022].
import { ApiClientError } from '../../api/client.ts';
import { AuthFlowError } from '../../auth/errors.ts';

/** Translated text of a failed API or Amplify call (never the raw server message). */
export function errorText(t: unknown, error: unknown): string {
  const translate = t as (key: string) => string;
  if (error instanceof ApiClientError) return translate(`errors:${error.messageKey}`);
  if (error instanceof AuthFlowError) return translate(`errors:${error.messageKey}`);
  return translate('errors:unknown');
}
