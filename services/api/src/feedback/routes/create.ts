// `POST /v1/feedback` (008, CL-17, CL-18, CL-19; D10, D11) [US-072] [FR-211] [NFR-010] [NFR-011] [NFR-014] [NFR-021]: general
// feedback from any signed-in screen (staff included) and extraction-problem reports with an optional page permission.
// Order: replay check (the same `Idempotency-Key` gives the same report, answered before any rate or import decision) ->
// rate limits (`feedback-create-sub`, `feedback-create-ip`, 429 with `Retry-After`) -> the import reference (owner 404,
// `import_not_ready` 409, `unknown_field` 400) -> one conditional `PutItem`.
// Logs: ids and the category only, never the text, a field value, a key or a URL (NFR-021).
import {
  FeedbackCreateSchema,
  FeedbackCreatedSchema,
  type FeedbackCreate,
  type FeedbackCreated,
} from '@truffe-pet-health/shared/api/feedback';
import { ID_SCOPES } from '@truffe-pet-health/shared/model/keys';
import { idempotencyKeyOf } from '../../imports/routes/common.ts';
import { canonicalRequestHash } from '../../imports/repository.ts';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { idFromKey } from '../../platform/deterministic-id.ts';
import { ConflictError, RateLimitedError } from '../../platform/errors.ts';
import { errorResponse, json, parseResponseBody } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import {
  rateLimit,
  route,
  type HttpEvent,
  type PlatformContext,
} from '../../platform/middleware/index.ts';
import { feedbackNow, guarded } from '../common.ts';
import { resolveImportRef } from '../import-ref.ts';
import { FEEDBACK_CREATE_IP_RATE_LIMIT, FEEDBACK_CREATE_SUB_RATE_LIMIT } from '../rate-limits.ts';
import {
  buildFeedbackItem,
  getFeedback,
  putFeedback,
  type StoredImportRef,
} from '../repository.ts';

export interface CreateFeedbackInput {
  sub: string;
  /** Raw `Idempotency-Key` header value. */
  idempotencyKey: string;
  request: FeedbackCreate;
  correlationId?: string | undefined;
  /** Called once the request is known NOT to be a replay (rate limits, 429). */
  admit?: (() => Promise<void>) | undefined;
}

export interface CreateFeedbackResult {
  replay: boolean;
  response: FeedbackCreated;
}

const idempotencyKeyReused = (): ConflictError =>
  new ConflictError({ details: { reason: 'idempotency_key_reused' } });

const createdView = (item: PlainItem): FeedbackCreated =>
  parseResponseBody(FeedbackCreatedSchema, {
    feedbackId: String(item.SK).replace(/^FEEDBACK#/, ''),
    category: item.category,
    status: 'open',
    createdAt: item.createdAt,
    ...(typeof item.pagePermissionUntil === 'string' && {
      pagePermissionUntil: item.pagePermissionUntil,
    }),
  });

export async function requestFeedbackCreate(
  input: CreateFeedbackInput,
): Promise<CreateFeedbackResult> {
  const { sub, request } = input;
  const now = feedbackNow();
  const feedbackId = idFromKey(sub, ID_SCOPES.feedback, input.idempotencyKey);
  const requestHash = canonicalRequestHash({
    category: request.category,
    text: request.text,
    context: request.context,
    importRef: 'importRef' in request ? request.importRef : undefined,
  });

  const replayOf = (existing: PlainItem | undefined): CreateFeedbackResult | undefined => {
    if (existing === undefined) return undefined;
    if (existing.requestHash !== requestHash) throw idempotencyKeyReused();
    return { replay: true, response: createdView(existing) };
  };

  // 1. Replay first: a retried request never fails on a rate limit or on an import that changed meanwhile.
  const replay = replayOf(await getFeedback(sub, feedbackId, { consistent: true, now }));
  if (replay !== undefined) return replay;

  // 2. Rate limits, then the import reference (reports only).
  await input.admit?.();
  let importRef: StoredImportRef | undefined;
  let allowPage = false;
  if ('importRef' in request) {
    const resolved = await resolveImportRef({ sub, importRef: request.importRef, now });
    importRef = resolved.ref;
    allowPage = resolved.allowPage;
  }

  // 3. One conditional put.
  const item = buildFeedbackItem({
    sub,
    feedbackId,
    category: request.category,
    text: request.text,
    screen: request.context?.screen,
    importRef,
    allowPage,
    requestHash,
    now,
  });
  const put = await putFeedback(item);
  if (put.outcome === 'exists') {
    // Lost the race against the same key: the stored item decides (replay or 409).
    const raced = replayOf(
      put.item ?? (await getFeedback(sub, feedbackId, { consistent: true, now })),
    );
    if (raced !== undefined) return raced;
    throw idempotencyKeyReused();
  }
  logger.info('feedback created', {
    event: 'FeedbackCreated',
    correlationId: input.correlationId,
    feedbackId,
    category: request.category,
    hasImportRef: importRef !== undefined,
    pagePermission: item.pagePermissionUntil !== undefined,
  });
  return { replay: false, response: createdView(item) };
}

/** The create limits run AFTER the replay check: `requestFeedbackCreate` calls `admit` only for a first request. */
const admitCreate = (event: HttpEvent, context: PlatformContext) => async (): Promise<void> => {
  const limiter = rateLimit([FEEDBACK_CREATE_SUB_RATE_LIMIT, FEEDBACK_CREATE_IP_RATE_LIMIT]);
  await (limiter.before as (request: unknown) => Promise<void>)({ event, context });
};

export const postFeedback = route<undefined, undefined, FeedbackCreate>(
  { schemas: { body: FeedbackCreateSchema } },
  async ({ auth, body, event, context, correlationId }) =>
    guarded(
      correlationId,
      async () => {
        let result: CreateFeedbackResult;
        try {
          result = await requestFeedbackCreate({
            sub: auth.sub,
            idempotencyKey: idempotencyKeyOf(event.headers ?? {}),
            request: body,
            correlationId,
            admit: admitCreate(event, context),
          });
        } catch (err) {
          if (err instanceof RateLimitedError) {
            const retryAfter = Number(err.details?.retryAfter);
            return errorResponse(429, err.toApiError(), {
              correlationId,
              ...(Number.isFinite(retryAfter) && {
                headers: { 'retry-after': String(retryAfter) },
              }),
            });
          }
          throw err;
        }
        if (result.replay) {
          return json(200, result.response, {
            correlationId,
            headers: { 'idempotent-replay': 'true' },
          });
        }
        return json(201, result.response, { correlationId });
      },
      'feedback.create',
    ),
);
