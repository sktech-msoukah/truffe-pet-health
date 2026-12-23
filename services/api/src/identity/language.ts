// PUT /v1/me/language [US-015] [FR-033] [FR-034]: sets the account language (PROFILE.language + Cognito `locale`).
// Idempotent. Audited (`account.language.changed`). 002's preferences endpoint reuses `setLanguage` (profile.ts).
import { LanguageRequestSchema, type LanguageRequest } from '@truffe-pet-health/shared/api/me';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { writeAudit } from '../platform/audit.ts';
import { ok } from '../platform/http.ts';
import { route } from '../platform/middleware/index.ts';
import { invalidateSession } from '../platform/middleware/session-guard.ts';
import { setLanguage } from './profile.ts';
import { loadSession } from './session.ts';

const userPoolId = (): string => {
  const value = process.env.USER_POOL_ID;
  if (!value) throw new Error('Missing environment variable USER_POOL_ID');
  return value;
};

/** Protected route; body validated with `LanguageRequestSchema` (400 `VALIDATION_FAILED` otherwise). */
export const putLanguage = route<undefined, undefined, LanguageRequest>(
  { allowPendingAcceptances: true, schemas: { body: LanguageRequestSchema } },
  async ({ auth, body, correlationId }) => {
    const { sub } = auth;
    await setLanguage(userPoolId(), sub, body.language);
    // Same-Lambda write: the next guarded request must see the change at once.
    invalidateSession(sub);
    await writeAudit({
      action: AuditAction.LANGUAGE_CHANGED,
      actorId: sub,
      targetType: 'user',
      targetId: sub,
      correlationId: correlationId ?? '',
      reason: `language=${body.language}`,
    });
    return ok(await loadSession(sub), { correlationId });
  },
);
