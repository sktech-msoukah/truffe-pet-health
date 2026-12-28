// `GET /v1/admin/feedback/{userId}/{feedbackId}` (008, CL-20, CL-23; D12) [US-072] [FR-212] [FR-194] [NFR-013] [NFR-014]:
// one report with its `ETag` (the version). Roles `support`, `admin`, `rules-editor` (404 otherwise); a rules editor alone
// sees `rule_error` reports only (another category is 404). The audit entry `feedback.viewed` (target `feedback`,
// `<userId>/<feedbackId>`, details `category`, never the text) is written after the checks and BEFORE the response: when it
// fails the answer is a 503 and no data leaves (`AuditWriteError` mapped to `ServiceUnavailableError`).
import { FeedbackParamsSchema, type FeedbackParams } from '@truffe-pet-health/shared/api/feedback';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { etagHeaders } from '../../pets/common.ts';
import { writeAudit } from '../../platform/audit.ts';
import { NotFoundError } from '../../platform/errors.ts';
import { json } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import { asRoles, feedbackNow, guarded, seesAllCategories } from '../common.ts';
import { getFeedback } from '../repository.ts';
import { STAFF_READ_RATE_LIMIT } from './list.ts';
import { toDetail } from '../view.ts';

export const getOneFeedback = route<FeedbackParams>(
  {
    staff: { roles: ['support', 'admin', 'rules-editor'] },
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
        if (!seesAllCategories(roles) && item.category !== 'rule_error') throw new NotFoundError();
        const view = toDetail(item, roles, now);
        await writeAudit({
          action: AuditAction.FEEDBACK_VIEWED,
          actorId: auth.sub,
          actorRoles: roles,
          targetType: 'feedback',
          targetId: `${userId}/${path.feedbackId}`,
          correlationId: correlationId ?? 'unknown',
          details: { category: String(item.category) },
        });
        logger.info('feedback viewed', {
          event: 'FeedbackViewed',
          correlationId,
          feedbackId: path.feedbackId,
        });
        return json(200, view, { correlationId, headers: etagHeaders(view.version) });
      },
      'feedback.detail',
    ),
);
