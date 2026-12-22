// GET /v1/admin/me [US-007] [FR-014] [FR-190]: back-office access check. The staff guard has already confirmed the
// role (token claim AND live Cognito group AND TOTP, else 404), so reaching the handler means access is granted.
import { AdminMeSchema } from '@truffe-pet-health/shared/api/admin';
import { ACCOUNT_LIMITS, ACCOUNT_RATE_SCOPES } from '@truffe-pet-health/shared/account/limits';
import { NotFoundError } from '../platform/errors.ts';
import { ok, parseResponseBody } from '../platform/http.ts';
import { route } from '../platform/middleware/index.ts';

export const adminMeRouteOptions = {
  staff: { roles: ['admin', 'support', 'rules-editor'] as const },
  rateLimit: [
    { scope: ACCOUNT_RATE_SCOPES.adminRead, key: 'sub', ...ACCOUNT_LIMITS.adminRead },
  ] as const,
};

export const getAdminMe = route(adminMeRouteOptions, ({ context, correlationId }) => {
  const roles = context.staffRoles ?? [];
  if (roles.length === 0) throw new NotFoundError();
  return ok(parseResponseBody(AdminMeSchema, { roles: [...roles] }), { correlationId });
});
