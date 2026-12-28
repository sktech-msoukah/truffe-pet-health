// `GET /v1/admin/feedback/{userId}/{feedbackId}/page` (008, CL-21, D12) [US-072] [FR-212] [FR-194] [NFR-013] [NFR-014]: a
// 60 s presigned GET of the one page rendition the user allowed. Role `support` ONLY (an admin without it gets 404, FR-212
// exception of architecture section 6). Order: consistent read of the report -> `pageDecision` (404 `no_page_permission` or
// `page_permission_ended`) -> `resolvePageObject` (404 `page_unavailable`) -> presign (local) -> audit `feedback.page_viewed`
// (details `category`) -> response with `Cache-Control: no-store`. When the audit fails the URL is dropped (503). The URL and
// the key are never logged. This is the only module that imports the presigner.
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  FeedbackPageUrlSchema,
  FeedbackParamsSchema,
  type FeedbackParams,
} from '@truffe-pet-health/shared/api/feedback';
import { FEEDBACK_LIMITS } from '@truffe-pet-health/shared/feedback/limits';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { documentsBucket, documentsS3 } from '../../documents/storage.ts';
import { writeAudit } from '../../platform/audit.ts';
import { NotFoundError } from '../../platform/errors.ts';
import { json, parseResponseBody } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import { asRoles, feedbackNow, guarded } from '../common.ts';
import { pageDecision, resolvePageObject } from '../page-access.ts';
import { getFeedback } from '../repository.ts';
import { STAFF_READ_RATE_LIMIT } from './list.ts';

export const getFeedbackPage = route<FeedbackParams>(
  {
    staff: { roles: ['support'] },
    schemas: { path: FeedbackParamsSchema },
    rateLimit: STAFF_READ_RATE_LIMIT,
  },
  async ({ auth, path, context, correlationId }) =>
    guarded(
      correlationId,
      async () => {
        const now = feedbackNow();
        const roles = asRoles(context.staffRoles);
        const userId = path.userId.toLowerCase();
        const item = await getFeedback(userId, path.feedbackId, { consistent: true, now });
        if (item === undefined) throw new NotFoundError();
        const decision = pageDecision(item, roles, now);
        if (decision !== 'allowed') throw new NotFoundError({ details: { reason: decision } });
        const key = await resolvePageObject(item, now);
        if (key === undefined) throw new NotFoundError({ details: { reason: 'page_unavailable' } });

        const url = await getSignedUrl(
          documentsS3(),
          new GetObjectCommand({ Bucket: documentsBucket(), Key: key }),
          { expiresIn: FEEDBACK_LIMITS.pageUrlSeconds, signingDate: now },
        );
        await writeAudit({
          action: AuditAction.FEEDBACK_PAGE_VIEWED,
          actorId: auth.sub,
          actorRoles: roles,
          targetType: 'feedback',
          targetId: `${userId}/${path.feedbackId}`,
          correlationId: correlationId ?? 'unknown',
          details: { category: String(item.category) },
        });
        logger.info('feedback page url issued', {
          event: 'FeedbackPageViewed',
          correlationId,
          feedbackId: path.feedbackId,
        });
        const expiresAt = new Date(
          now.getTime() + FEEDBACK_LIMITS.pageUrlSeconds * 1000,
        ).toISOString();
        return json(200, parseResponseBody(FeedbackPageUrlSchema, { url, expiresAt }), {
          correlationId,
          headers: { 'cache-control': 'no-store' },
        });
      },
      'feedback.page',
    ),
);
