// `POST /v1/admin/feedback/{userId}/{feedbackId}/resolve` (008, CL-22, CL-23; data-model 008 section 4) [US-072] [FR-212]
// [FR-194] [NFR-013] [NFR-014] [NFR-020]: marks a report resolved (ends the page permission, TTL 12 months). Roles `support`,
// `admin` (a rules editor gets 404). `If-Match` is the report version.
// One consistent read gives the category for the audit details (and the quick 404, replay and 409); the decision is made by
// the transaction [Update FEEDBACK# with `#version = :v AND #status = :open` and `ALL_OLD` on failure, Put audit
// `feedback.resolved`]: absent -> 404; already resolved -> 200 with the stored report and NO audit entry (the audit item is
// only ever written by the transaction that resolves, so there is exactly one); another version -> 409 `details.current`.
// The audit item is built once and every retry of the transaction resends it unchanged.
import { ACCOUNT_LIMITS, ACCOUNT_RATE_SCOPES } from '@truffe-pet-health/shared/account/limits';
import { FeedbackParamsSchema, type FeedbackParams } from '@truffe-pet-health/shared/api/feedback';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { etagHeaders, expectedVersion } from '../../pets/common.ts';
import { buildAuditItem } from '../../platform/audit.ts';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { ConflictError, NotFoundError } from '../../platform/errors.ts';
import { json } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route, type RateLimitOptions } from '../../platform/middleware/index.ts';
import { asRoles, feedbackNow, guarded } from '../common.ts';
import { getFeedback, resolveFeedbackItem } from '../repository.ts';
import { toDetail } from '../view.ts';

const STAFF_WRITE_RATE_LIMIT: readonly RateLimitOptions[] = [
  { scope: ACCOUNT_RATE_SCOPES.adminWrite, key: 'sub', ...ACCOUNT_LIMITS.adminWrite },
];

export const postResolveFeedback = route<FeedbackParams>(
  {
    staff: { roles: ['support', 'admin'] },
    schemas: { path: FeedbackParamsSchema },
    rateLimit: STAFF_WRITE_RATE_LIMIT,
  },
  async ({ auth, path, event, context, correlationId }) =>
    guarded(
      correlationId,
      async () => {
        const now = feedbackNow();
        const roles = asRoles(context.staffRoles);
        const version = expectedVersion(event.headers ?? {});
        const userId = path.userId.toLowerCase();
        const respond = (item: PlainItem) => {
          const view = toDetail(item, roles, now);
          return json(200, view, { correlationId, headers: etagHeaders(view.version) });
        };
        const conflict = (item: PlainItem): ConflictError =>
          new ConflictError({ details: { current: toDetail(item, roles, now) } });

        const stored = await getFeedback(userId, path.feedbackId, { consistent: true, now });
        if (stored === undefined) throw new NotFoundError();
        if (stored.status === 'resolved') return respond(stored);
        if (Number(stored.version) !== version) throw conflict(stored);

        const auditItem = buildAuditItem(
          {
            action: AuditAction.FEEDBACK_RESOLVED,
            actorId: auth.sub,
            actorRoles: roles,
            targetType: 'feedback',
            targetId: `${userId}/${path.feedbackId}`,
            correlationId: correlationId ?? 'unknown',
            details: { category: String(stored.category) },
          },
          { now },
        );
        const result = await resolveFeedbackItem({
          sub: userId,
          feedbackId: path.feedbackId,
          expectedVersion: version,
          staffSub: auth.sub,
          now,
          auditItem,
        });
        switch (result.outcome) {
          case 'absent':
            throw new NotFoundError();
          case 'already_resolved':
            return respond(result.item);
          case 'version_conflict':
            throw conflict(result.item);
          case 'resolved': {
            logger.info('feedback resolved', {
              event: 'FeedbackResolved',
              correlationId,
              feedbackId: path.feedbackId,
            });
            const next: PlainItem = { ...stored, ...result.fields, status: 'resolved' };
            next.GSI2PK = 'FEEDBACK#resolved';
            delete next.pagePermissionUntil;
            return respond(next);
          }
        }
      },
      'feedback.resolve',
    ),
);
