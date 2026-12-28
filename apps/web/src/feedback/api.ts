// Feedback data layer of 008 (D15) [US-072] [FR-211]: `POST /v1/feedback` with one `Idempotency-Key` per submission
// (reused by every retry of it). Bodies are validated with the shared schema; nothing is stored in the browser.
import {
  FeedbackCreatedSchema,
  type FeedbackCreate,
  type FeedbackCreated,
} from '@truffe-pet-health/shared/api/feedback';
import {
  useMutation,
  type UseMutationOptions,
  type UseMutationResult,
} from '@tanstack/react-query';
import { apiRequest } from '../api/client.ts';

export { newIdempotencyKey, useIdempotencyKey } from '../api/reminders.ts';
export type { FeedbackCreate, FeedbackCreated };

export function createFeedback(
  body: FeedbackCreate,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<FeedbackCreated> {
  return apiRequest('/v1/feedback', {
    method: 'POST',
    body,
    headers: { 'idempotency-key': idempotencyKey },
    schema: FeedbackCreatedSchema,
    ...(signal ? { signal } : {}),
  });
}

export function useCreateFeedback(
  options: Pick<
    UseMutationOptions<FeedbackCreated, Error, { body: FeedbackCreate; idempotencyKey: string }>,
    'onSuccess' | 'onError'
  > = {},
): UseMutationResult<FeedbackCreated, Error, { body: FeedbackCreate; idempotencyKey: string }> {
  return useMutation({
    mutationFn: ({ body, idempotencyKey }) => createFeedback(body, idempotencyKey),
    ...options,
  });
}
